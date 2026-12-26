import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTFIT } from '../src/outfit';
import { exportPeople, MAX_BACKUP_BYTES, planRestore } from '../src/peopleBackup';
import { currentEntry, makeEntry, MAX_ROSTER_ENTRIES, type Roster } from '../src/roster';
import { encodeSeed } from '../src/seed';

function people(...names: string[]): Roster {
  const entries = names.map(name => makeEntry(encodeSeed({ ...DEFAULT_OUTFIT, name })));
  return { entries, currentId: entries[entries.length - 1].id };
}

describe('portable people backups', () => {
  it('exports only recipes, active first, never local IDs, metadata or settings', () => {
    const source = people('夏', '冬');
    const [summer, winter] = source.entries;
    expect(JSON.parse(exportPeople({ ...source, settings: 'private' } as Roster))).toEqual({
      format: 'fitting-room.people.v1',
      seeds: [winter.seed, summer.seed],
    });
  });

  it('restores the active person and a full list on a new device without importing IDs', () => {
    const source = people(...Array.from({ length: MAX_ROSTER_ENTRIES }, (_, i) => i + 'あ'.repeat(30)));
    const backup = exportPeople(source);
    expect(new Blob([backup]).size).toBeLessThan(MAX_BACKUP_BYTES);
    const plan = planRestore(people(''), backup);
    expect(plan.status).toBe('ready');
    if (plan.status !== 'ready') return;
    expect(plan.replacesStarter).toBe(true);
    const next = plan.apply()!;
    expect(currentEntry(next).seed).toBe(currentEntry(source).seed);
    expect(next.entries).toHaveLength(MAX_ROSTER_ENTRIES);
    expect(exportPeople(next)).toEqual(backup);
    expect(next.entries.every(e => !source.entries.some(s => s.id === e.id))).toBe(true);
    expect(planRestore(next, backup)).toEqual({ status: 'unchanged', skipped: 0 });
  });

  it('keeps local selection and same-name variants, preserving intentional duplicates once', () => {
    const local = people('夏', '冬');
    const source = people('夏', '夏', '冬');
    currentEntry(source).seed = encodeSeed({ ...DEFAULT_OUTFIT, name: '冬', topStyle: 'dress' });
    const backup = exportPeople(source);
    const before = structuredClone(local);
    const plan = planRestore(local, backup);
    expect(plan.status).toBe('ready');
    if (plan.status !== 'ready') return;
    expect(plan.replacesStarter).toBe(false);
    expect(plan.additions).toHaveLength(2);
    const next = plan.apply()!;
    expect(currentEntry(next)).toEqual(currentEntry(local));
    expect(next.entries.slice(0, 2)).toEqual(before.entries);
    expect(planRestore(next, backup)).toEqual({ status: 'unchanged', skipped: 0 });
    expect(local).toEqual(before);
  });

  it('reuses the starter if it is part of the backup', () => {
    const local = people('');
    const source = people('', 'A');
    const plan = planRestore(local, exportPeople(source));
    expect(plan.status).toBe('ready');
    if (plan.status !== 'ready') return;
    expect(plan.replacesStarter).toBe(false);
    const next = plan.apply()!;
    expect(next.entries[0]).toBe(local.entries[0]);
    expect(currentEntry(next).seed).toBe(currentEntry(source).seed);
  });

  it('only restores a fitting subset after matching, never an automatic partial import', () => {
    const local = people(...Array.from({ length: MAX_ROSTER_ENTRIES - 1 }, (_, i) => String(i)));
    const before = structuredClone(local);
    const backup = exportPeople(people('1', 'A', 'B', 'C'));
    const plan = planRestore(local, backup);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.capacity).toBe(1);
    expect(plan.additions).toHaveLength(3);
    expect(plan.apply()).toBeNull();
    for (const indices of [[], [0, 1], [-1], [3]]) expect(plan.apply(new Set(indices))).toBeNull();
    const next = plan.apply(new Set([2]))!;
    expect(next.entries).toEqual([...local.entries, plan.additions[2]]);
    expect(next.currentId).toBe(local.currentId);
    expect(planRestore(next, backup)).toEqual({ status: 'full', skipped: 0 });
    expect(local).toEqual(before);
  });

  it('opens the first checked person in file order if the original active person is skipped', () => {
    const backup = exportPeople(people('A', 'B', 'C'));
    const plan = planRestore(people(''), backup);
    if (plan.status !== 'ready') throw Error(plan.status);
    const next = plan.apply(new Set([2, 1]))!;
    expect(next.entries).toEqual(plan.additions.slice(1));
    expect(currentEntry(next)).toBe(plan.additions[1]);
    const again = planRestore(next, backup);
    if (again.status !== 'ready') throw Error(again.status);
    expect(again.additions.map(e => e.seed)).toEqual([plan.additions[0].seed]);
  });

  it('requires an explicit selection when the active person and other rows cannot be read', () => {
    const local = people('');
    const before = structuredClone(local);
    const [a, b] = people('A', 'B').entries;
    const file = JSON.stringify({ format: 'fitting-room.people.v1', seeds: ['broken', a.seed, 42, b.seed] });
    const plan = planRestore(local, file);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.skipped).toBe(2);
    expect(plan.replacesStarter).toBe(true);
    expect(plan.apply()).toBeNull();
    expect(plan.apply(new Set())).toBeNull();
    expect(plan.apply(new Set([3]))).toBeNull();
    const next = plan.apply(new Set([1]))!;
    expect(next.entries).toHaveLength(1);
    expect(currentEntry(next).seed).toBe(b.seed);
    expect(local).toEqual(before);
  });

  it('counts unreadable rows separately from matches and keeps capacity and duplicate rules', () => {
    const local = people(...Array.from({ length: MAX_ROSTER_ENTRIES - 1 }, (_, i) => String(i)));
    const seed = currentEntry(local).seed;
    const data = { format: 'fitting-room.people.v1', seeds: [seed, null, seed, 'broken'] };
    const file = JSON.stringify(data);
    const plan = planRestore(local, file);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.skipped).toBe(2);
    expect(plan.additions).toHaveLength(1);
    const next = plan.apply(new Set([0]))!;
    expect(next.currentId).toBe(local.currentId);
    expect(planRestore(next, file)).toEqual({ status: 'unchanged', skipped: 2 });
    data.seeds.push(seed);
    expect(planRestore(next, JSON.stringify(data))).toEqual({ status: 'full', skipped: 2 });
  });

  it('rejects unknown, empty, oversized and wholly unreadable lists', () => {
    const local = people('Local');
    const before = structuredClone(local);
    const seed = encodeSeed(DEFAULT_OUTFIT);
    for (const text of [
      '{', 'null', '{}', JSON.stringify({ format: 'other', seeds: [seed] }),
      ...[[], [null, 42, 'broken'], Array(51).fill(seed), [seed, ...Array(50).fill(null)]].map(seeds =>
        JSON.stringify({ format: 'fitting-room.people.v1', seeds })),
    ]) expect(planRestore(local, text)).toEqual({ status: 'invalid' });
    expect(local).toEqual(before);
  });
});
