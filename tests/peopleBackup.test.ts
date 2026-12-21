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
    expect(currentEntry(plan.next).seed).toBe(currentEntry(source).seed);
    expect(plan.next.entries).toHaveLength(MAX_ROSTER_ENTRIES);
    expect(exportPeople(plan.next)).toEqual(backup);
    expect(plan.next.entries.every(e => !source.entries.some(s => s.id === e.id))).toBe(true);
    expect(planRestore(plan.next, backup)).toEqual({ status: 'unchanged' });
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
    expect(currentEntry(plan.next)).toEqual(currentEntry(local));
    expect(plan.next.entries.slice(0, 2)).toEqual(before.entries);
    expect(planRestore(plan.next, backup)).toEqual({ status: 'unchanged' });
    expect(local).toEqual(before);
  });

  it('reuses the starter if it is part of the backup', () => {
    const local = people('');
    const source = people('', 'A');
    const plan = planRestore(local, exportPeople(source));
    expect(plan.status).toBe('ready');
    if (plan.status !== 'ready') return;
    expect(plan.replacesStarter).toBe(false);
    expect(plan.next.entries[0]).toBe(local.entries[0]);
    expect(currentEntry(plan.next).seed).toBe(currentEntry(source).seed);
  });

  it('counts only missing slots and refuses the entire import if they do not fit', () => {
    const local = people(...Array.from({ length: MAX_ROSTER_ENTRIES - 1 }, (_, i) => String(i)));
    const before = structuredClone(local);
    expect(planRestore(local, exportPeople(people('1', 'A', 'B', 'C')))).toEqual({ status: 'full', needed: 2 });
    expect(local).toEqual(before);
  });

  it('rejects unknown, empty, oversized and partly corrupt lists as a whole', () => {
    const local = people('Local');
    const before = structuredClone(local);
    const seed = encodeSeed(DEFAULT_OUTFIT);
    for (const text of [
      '{', 'null', '{}', JSON.stringify({ format: 'other', seeds: [seed] }),
      ...[[], [seed, 42], [seed, 'broken'], Array(51).fill(seed)].map(seeds =>
        JSON.stringify({ format: 'fitting-room.people.v1', seeds })),
    ]) expect(planRestore(local, text)).toEqual({ status: 'invalid' });
    expect(local).toEqual(before);
  });
});
