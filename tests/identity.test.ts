import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_OUTFIT,
  NAME_MAX_CHARS,
  NAME_MAX_UTF8_BYTES,
  sanitizeName,
  sanitizeOutfit,
  saveOutfit,
  type Outfit,
} from '../src/outfit';
import { decodeSeed, encodeSeed } from '../src/seed';
import { exportPeople, planRestore } from '../src/peopleBackup';
import { embedSeedInPng, extractSeedFromPng } from '../src/cardseed';
import { synthesizeCharacter } from '../src/genetics';
import { DEFAULT_CHARACTER } from '../src/character';
import {
  MAX_ROSTER_ENTRIES,
  addEntry,
  currentEntry,
  ROSTER_STORAGE_KEY,
  RosterStore,
  makeEntry,
  removeEntry,
  renameEntry,
  restoreEntry,
  sanitizeRoster,
  upsertCurrent,
  type Roster,
} from '../src/roster';
import {
  MAX_LINEAGE_EVENTS,
  loadLineage,
  recordLineage,
  sanitizeLineage,
  type LineageEvent,
} from '../src/lineage';

class FakeStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

/** The v4 core bytes of a state: encode as v5, take the first
 *  34 bytes, rewrite the version byte — the v5 core is the v4
 *  layout byte for byte. */
function v4BytesOf(outfit: Outfit): number[] {
  const bytes = [...Buffer.from(encodeSeed(outfit).slice(4), 'base64url')];
  return [4, ...bytes.slice(1, 34)];
}

function seedFromBytes(prefix: string, bytes: number[]): string {
  return `${prefix}${Buffer.from(bytes).toString('base64url')}`;
}

describe('display name (sanitizeName)', () => {
  it('keeps ordinary names, trims and collapses whitespace', () => {
    expect(sanitizeName('ミライ')).toBe('ミライ');
    expect(sanitizeName('  Mirai   Chan  ')).toBe('Mirai Chan');
    expect(sanitizeName('A B')).toBe('A B');
  });

  it('rejects non-strings and strips control characters', () => {
    expect(sanitizeName(null)).toBe('');
    expect(sanitizeName(42)).toBe('');
    expect(sanitizeName(undefined)).toBe('');
    expect(sanitizeName('A\u0007B\nC\tD')).toBe('ABCD');
    expect(sanitizeName('')).toBe('');
    expect(sanitizeName('   ')).toBe('');
  });

  it('truncates at the character cap', () => {
    const long = 'あ'.repeat(NAME_MAX_CHARS + 6);
    expect([...sanitizeName(long)].length).toBe(NAME_MAX_CHARS);
  });

  it('truncates at the UTF-8 byte budget, on a code-point boundary', () => {
    // 24 emoji fit the character cap but not the byte budget
    // (4 bytes each): 72 / 4 = 18 survive, none split.
    const emojis = '🌸'.repeat(NAME_MAX_CHARS);
    const out = sanitizeName(emojis);
    expect([...out].length).toBe(NAME_MAX_UTF8_BYTES / 4);
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(NAME_MAX_UTF8_BYTES);
  });

  it('sanitizeOutfit carries a valid name and drops an invalid one', () => {
    expect(sanitizeOutfit({ name: 'ミライ' }).name).toBe('ミライ');
    expect(sanitizeOutfit({ name: 42 }).name).toBe('');
    expect(sanitizeOutfit({})).toEqual(DEFAULT_OUTFIT); // pre-identity save: unnamed
  });
});

describe('seed name block (v5 introduced it; v6 is the current format)', () => {
  const named: Outfit = { ...DEFAULT_OUTFIT, name: 'ミライ' };

  it('round-trips a Japanese name exactly', () => {
    const seed = encodeSeed(named);
    expect(seed.startsWith('FR6-')).toBe(true);
    const back = decodeSeed(seed);
    expect(back).not.toBeNull();
    expect(back!.name).toBe('ミライ');
    expect(encodeSeed(back!)).toBe(seed);
  });

  it('round-trips emoji and mixed names', () => {
    for (const name of ['🌸さくら🌸', 'Mirai-chan 2', 'Æthel']) {
      const back = decodeSeed(encodeSeed({ ...DEFAULT_OUTFIT, name }));
      expect(back!.name).toBe(name);
    }
  });

  it('an unnamed person round-trips as unnamed', () => {
    expect(decodeSeed(encodeSeed(DEFAULT_OUTFIT))!.name).toBe('');
  });

  it('a name at both caps round-trips exactly (24 chars = 72 UTF-8 bytes)', () => {
    const name = 'あ'.repeat(NAME_MAX_CHARS);
    expect(new TextEncoder().encode(name).length).toBe(NAME_MAX_UTF8_BYTES);
    expect(decodeSeed(encodeSeed({ ...DEFAULT_OUTFIT, name }))!.name).toBe(name);
  });

  it('an over-cap name is truncated by the encoder, never spilled', () => {
    const back = decodeSeed(encodeSeed({ ...DEFAULT_OUTFIT, name: 'あ'.repeat(30) }));
    expect(back!.name).toBe('あ'.repeat(NAME_MAX_CHARS));
  });

  it('v1–v4 seeds decode with no name', () => {
    const v4 = seedFromBytes('FR4-', v4BytesOf(named));
    const back = decodeSeed(v4);
    expect(back).not.toBeNull();
    expect(back!.name).toBe('');
    // and the rest of the person is untouched by the version gap:
    // the v4 decode is the v5 decode of the same person, minus
    // the name (compared at the encoded level, where round-trips
    // are exact — see character.test.ts).
    expect(back).toEqual({ ...decodeSeed(encodeSeed(named))!, name: '' });
  });

  it('rejects a v5 whose name length byte disagrees with the payload', () => {
    const core = v4BytesOf(DEFAULT_OUTFIT);
    core[0] = 5;
    // declares 5 name bytes, supplies 2
    expect(decodeSeed(seedFromBytes('FR5-', [...core, 5, 0x41, 0x42]))).toBeNull();
    // trailing garbage after a complete name block
    const good = [...Buffer.from(encodeSeed(named).slice(4), 'base64url')];
    expect(decodeSeed(seedFromBytes('FR5-', [...good, 0]))).toBeNull();
    // no name block at all (v4 length carrying the v5 byte)
    expect(decodeSeed(seedFromBytes('FR5-', core))).toBeNull();
  });

  it('rejects a v5 whose name exceeds the byte budget', () => {
    const core = v4BytesOf(DEFAULT_OUTFIT);
    core[0] = 5;
    const tooLong = new Array(NAME_MAX_UTF8_BYTES + 1).fill(0x41);
    expect(decodeSeed(seedFromBytes('FR5-', [...core, tooLong.length, ...tooLong]))).toBeNull();
  });

  it('rejects a v5 whose name block is not valid UTF-8', () => {
    const core = v4BytesOf(DEFAULT_OUTFIT);
    core[0] = 5;
    expect(decodeSeed(seedFromBytes('FR5-', [...core, 2, 0xff, 0xfe]))).toBeNull();
  });

  it('sanitizes (does not reject) a structurally sound but dirty name', () => {
    const core = v4BytesOf(DEFAULT_OUTFIT);
    core[0] = 5;
    const dirty = [...new TextEncoder().encode('A\u0007 B')];
    const back = decodeSeed(seedFromBytes('FR5-', [...core, dirty.length, ...dirty]));
    expect(back).not.toBeNull();
    expect(back!.name).toBe('A B');
  });
});

describe('roster conflict recovery', () => {
  const seed = (name: string) => encodeSeed({ ...DEFAULT_OUTFIT, name });
  function conflict() {
    const storage = new FakeStorage();
    const tab = new RosterStore(storage);
    const initial = tab.load().roster;
    const other = new RosterStore(storage);
    const latest = upsertCurrent(other.load().roster, seed('Other tab'));
    expect(other.save(latest)).toBe('saved');
    const local = upsertCurrent(initial, seed('Local'));
    expect(tab.save(local)).toBe('conflict');
    return { storage, tab, local, other, latest };
  }

  it('previews without writing, saves both versions, and resumes autosave on the copy', () => {
    const { storage, tab, local, latest } = conflict();
    const plan = tab.planRecovery(local);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(new RosterStore(storage).load().roster).toEqual(latest);
    expect(plan.additions.map(e => e.seed)).toEqual([seed('Local')]);
    expect(plan.next.currentId).not.toBe(local.currentId);
    expect(plan.commit()).toBe('saved');
    expect(tab.status).toBe('saved');
    expect(tab.save(upsertCurrent(plan.next, seed('Later')))).toBe('saved');
    const saved = new RosterStore(storage).load().roster;
    expect(currentEntry(saved).seed).toBe(seed('Later'));
    expect(saved.entries).toContainEqual(currentEntry(latest));
    expect(saved.entries).toHaveLength(2);
  });

  it('keeps local edits and additions without replaying deletions from either side', () => {
    const storage = new FakeStorage();
    const tab = new RosterStore(storage);
    const entries = ['A', 'B', 'C', 'D'].map(name => makeEntry(seed(name)));
    const [a, b, c, d] = entries;
    tab.load();
    const original = { entries, currentId: a.id };
    tab.save(original);
    const local = addEntry(removeEntry(upsertCurrent(original, seed('Edited A')), b.id), seed('New'))!;
    const other = new RosterStore(storage);
    other.save(removeEntry(other.load().roster, c.id));
    expect(tab.save(local)).toBe('conflict');
    const plan = tab.planRecovery(local);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.additions.map(e => e.seed)).toEqual([seed('Edited A'), seed('New')]);
    expect(plan.next.entries).toEqual([a, b, d, ...plan.additions]);
    expect(currentEntry(plan.next).seed).toEqual(seed('New'));
  });

  it('rejoins without an extra slot when both tabs made the same edit', () => {
    const { tab, latest } = conflict();
    const plan = tab.planRecovery(latest);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.additions).toEqual([]);
    expect(plan.next).toEqual(latest);
    expect(plan.commit()).toBe('saved');
  });

  it('rejects a stale confirmation and can re-plan with the latest changes', () => {
    const { storage, tab, local, other, latest } = conflict();
    const plan = tab.planRecovery(local);
    if (plan.status !== 'ready') throw Error(plan.status);
    const changed = addEntry(latest, seed('More'))!;
    other.save(changed);
    expect(plan.commit()).toBe('conflict');
    expect(tab.status).toBe('conflict');
    expect(new RosterStore(storage).load().roster).toEqual(changed);
    const fresh = tab.planRecovery(local);
    if (fresh.status !== 'ready') throw Error(fresh.status);
    expect(fresh.next.entries).toHaveLength(3);
    expect(fresh.commit()).toBe('saved');
  });

  it('does not advance the snapshot on a quota failure', () => {
    const { storage, tab, local, latest } = conflict();
    const plan = tab.planRecovery(local);
    if (plan.status !== 'ready') throw Error(plan.status);
    const write = storage.setItem.bind(storage);
    storage.setItem = () => { throw Error('Quota exceeded'); };
    expect(plan.commit()).toBe('blocked');
    storage.setItem = write;
    expect(tab.save(local)).toBe('conflict');
    expect(new RosterStore(storage).load().roster).toEqual(latest);
    expect(plan.commit()).toBe('saved');
  });

  it('rejects full, missing, corrupt and partially readable lists without overwriting them', () => {
    const { storage, tab, local, latest } = conflict();
    const entries = Array.from({ length: MAX_ROSTER_ENTRIES }, () => makeEntry(seed('Other')));
    storage.setItem(ROSTER_STORAGE_KEY, JSON.stringify({ entries, currentId: entries[0].id }));
    expect(tab.planRecovery(local)).toEqual({ status: 'full', needed: 1 });
    for (const raw of ['{broken', JSON.stringify({ ...latest, entries: [...latest.entries, {}] })]) {
      storage.setItem(ROSTER_STORAGE_KEY, raw);
      expect(tab.planRecovery(local).status).toBe('blocked');
      expect(storage.getItem(ROSTER_STORAGE_KEY)).toBe(raw);
    }
    storage.removeItem(ROSTER_STORAGE_KEY);
    expect(tab.planRecovery(local).status).toBe('blocked');
    expect(storage.getItem(ROSTER_STORAGE_KEY)).toBeNull();
  });
});

describe('confirmed roster deletion', () => {
  function setup(count = 2) {
    const storage = new FakeStorage();
    const entries = Array.from({ length: count }, (_, i) =>
      makeEntry(encodeSeed({ ...DEFAULT_OUTFIT, name: 'ミナ', hat: i ? 'cap' : 'none' }), i));
    const before = { entries, currentId: entries[0].id };
    storage.setItem(ROSTER_STORAGE_KEY, JSON.stringify(before));
    const store = new RosterStore(storage);
    const { roster } = store.load();
    return { storage, store, roster, before };
  }

  it.each([0, 1])('restores same-name person %i, including the original selection and order', index => {
    const { storage, store, roster, before } = setup(MAX_ROSTER_ENTRIES);
    const deletion = store.deletePerson(roster, roster.entries[index].id)!;
    expect(deletion.entry).toEqual(before.entries[index]);
    expect(deletion.next.entries).toHaveLength(MAX_ROSTER_ENTRIES - 1);
    expect(deletion.next.currentId).toBe(before.entries[index === 0 ? MAX_ROSTER_ENTRIES - 1 : 0].id);
    expect(deletion.undo(deletion.next)).toEqual(before);
    expect(deletion.undo(deletion.next)).toBeNull();
    expect(new RosterStore(storage).load().roster).toEqual(before);
  });

  it('removes the temporary default when undoing deletion of the last person', () => {
    const { storage, store, roster, before } = setup(1);
    const deletion = store.deletePerson(roster, roster.currentId)!;
    expect(currentEntry(deletion.next).seed).toBe(encodeSeed(DEFAULT_OUTFIT));
    expect(deletion.undo(deletion.next)).toEqual(before);
    expect(new RosterStore(storage).load().roster).toEqual(before);
  });

  it('never discards subsequent local edits or another tab’s additions', () => {
    const { storage, store, roster } = setup();
    const deletion = store.deletePerson(roster, roster.currentId)!;
    expect(deletion.undo(upsertCurrent(deletion.next, encodeSeed(DEFAULT_OUTFIT)))).toBeNull();
    const other = new RosterStore(storage);
    const latest = addEntry(other.load().roster, encodeSeed(DEFAULT_OUTFIT))!;
    other.save(latest);
    expect(deletion.undo(deletion.next)).toBeNull();
    expect(store.deletePerson(deletion.next, deletion.next.currentId)).toBeNull();
    expect(new RosterStore(storage).load().roster).toEqual(latest);
    store.load();
    expect(deletion.undo(deletion.next)).toBeNull();
  });

  it('keeps the previous list on failed deletion or undo and permits a retry', () => {
    const { storage, store, roster, before } = setup();
    const write = storage.setItem;
    const blocked = () => { throw Error('Quota exceeded'); };
    storage.setItem = blocked;
    expect(store.deletePerson(roster, roster.currentId)).toBeNull();
    expect(new RosterStore(storage).load().roster).toEqual(before);
    storage.setItem = write;
    const deletion = store.deletePerson(roster, roster.currentId)!;
    storage.setItem = blocked;
    expect(deletion.undo(deletion.next)).toBeNull();
    expect(new RosterStore(storage).load().roster).toEqual(deletion.next);
    storage.setItem = write;
    expect(deletion.undo(deletion.next)).toEqual(before);
  });

  it('does not write a salvaged or outdated list over the current snapshot', () => {
    const { storage, store, roster } = setup();
    const retained = roster.entries[1];
    for (const entries of [
      [...roster.entries, null], [null, retained], [retained, retained], [retained, makeEntry(encodeSeed(DEFAULT_OUTFIT))],
    ]) {
      const raw = JSON.stringify({ entries, currentId: roster.entries[1].id });
      storage.setItem(ROSTER_STORAGE_KEY, raw);
      store.load();
      expect(store.deletePerson(roster, roster.entries[1].id)).toBeNull();
      expect(storage.getItem(ROSTER_STORAGE_KEY)).toBe(raw);
    }
  });
});

describe('roster (multiple people, one device)', () => {
  const loadRoster = (storage: Storage) => new RosterStore(storage).load().roster;

  it('can retry a failed write with the latest edits and keep all people', () => {
    const storage = new FakeStorage();
    const store = new RosterStore(storage);
    const { roster } = store.load();
    const write = storage.setItem.bind(storage);
    storage.setItem = () => { throw new Error('Quota exceeded'); };
    const next = addEntry(roster, encodeSeed(DEFAULT_OUTFIT))!;
    expect(store.save(next)).toBe('blocked');
    expect(loadRoster(storage)).toEqual(roster);
    storage.setItem = write;
    const latest = upsertCurrent(next, encodeSeed({ ...DEFAULT_OUTFIT, name: 'Latest' }));
    expect(store.save(latest)).toBe('saved');
    expect(loadRoster(storage)).toEqual(latest);
  });

  it('never replaces an unreadable roster with a fresh person or a legacy save', () => {
    const storage = new FakeStorage();
    storage.setItem(ROSTER_STORAGE_KEY, '{broken');
    saveOutfit(DEFAULT_OUTFIT, storage);
    const store = new RosterStore(storage);
    const { roster } = store.load();
    expect(store.status).toBe('blocked');
    expect(store.save(roster)).toBe('conflict');
    expect(storage.getItem(ROSTER_STORAGE_KEY)).toBe('{broken');
  });

  it.each(['unknown seed', 'duplicate id', 'over capacity', 'malformed row'])(
    'protects the original list on autosave and retry after partial loading: %s', reason => {
      const storage = new FakeStorage();
      const person = makeEntry(encodeSeed({ ...DEFAULT_OUTFIT, name: 'Aoi' }), 100, 'a');
      const other = makeEntry(encodeSeed({ ...DEFAULT_OUTFIT, name: 'Mia' }), 90, 'b');
      let extra: unknown[] = [null];
      if (reason === 'unknown seed') extra = [makeEntry('FR99-future')];
      if (reason === 'duplicate id') extra = [{ ...other, id: 'a' }];
      if (reason === 'over capacity') {
        extra = Array.from({ length: MAX_ROSTER_ENTRIES - 1 }, () => makeEntry(other.seed, 1));
      }
      const raw = JSON.stringify({ entries: [person, other, ...extra], currentId: person.id });
      storage.setItem(ROSTER_STORAGE_KEY, raw);
      const store = new RosterStore(storage);
      const { roster, hadSavedPerson } = store.load();
      expect(hadSavedPerson).toBe(true);
      expect(store.status).toBe('partial');
      expect(currentEntry(roster)).toEqual(person);
      const edited = renameEntry(roster, person.id, 'Edited')!;
      expect(store.save(edited)).toBe('partial');
      expect(store.deletePerson(edited, other.id)).toBeNull();
      const read = storage.getItem.bind(storage);
      storage.getItem = () => { throw Error('Storage unavailable'); };
      expect(store.save(edited)).toBe('blocked');
      storage.getItem = read;
      expect(store.save(edited)).toBe('partial');
      expect(storage.getItem(ROSTER_STORAGE_KEY)).toBe(raw);

      const backup = planRestore(loadRoster(new FakeStorage()), exportPeople(edited));
      if (backup.status !== 'ready') throw Error(backup.status);
      const restored = backup.apply()!;
      expect(currentEntry(restored).seed).toBe(currentEntry(edited).seed);
      expect(restored.entries.map(e => e.seed).sort()).toEqual(edited.entries.map(e => e.seed).sort());
    },
  );

  it('requires reviewed recovery after another tab replaces a partial list with a complete one', () => {
    const storage = new FakeStorage();
    const person = makeEntry(encodeSeed(DEFAULT_OUTFIT));
    const latest = { currentId: person.id, entries: [person] };
    storage.setItem(ROSTER_STORAGE_KEY, JSON.stringify({ ...latest, entries: [person, null] }));
    const store = new RosterStore(storage);
    const edited = renameEntry(store.load().roster, person.id, 'Edited')!;
    storage.setItem(ROSTER_STORAGE_KEY, JSON.stringify(latest));
    expect(store.save(edited)).toBe('conflict');
    const plan = store.planRecovery(edited);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(loadRoster(storage)).toEqual(latest);
    expect(plan.commit()).toBe('saved');
    expect(plan.next.entries).toHaveLength(2);
    expect(store.save(plan.next)).toBe('saved');
  });

  it('recovers from disabled storage but never overwrites unseen edits on retry', () => {
    const storage = new FakeStorage();
    const store = new RosterStore(storage);
    const read = storage.getItem.bind(storage);
    storage.getItem = () => { throw new Error('Access denied'); };
    const { roster } = store.load();
    expect(store.status).toBe('blocked');
    expect(store.save(roster)).toBe('blocked');
    storage.getItem = read;
    expect(store.save(roster)).toBe('saved');
    const other = new RosterStore(storage);
    const changed = addEntry(other.load().roster, encodeSeed({ ...DEFAULT_OUTFIT, name: 'Other' }))!;
    expect(other.save(changed)).toBe('saved');
    expect(store.save(roster)).toBe('conflict');
    expect(loadRoster(storage)).toEqual(changed);
  });

  it('migrates the pre-roster single save without losing the person', () => {
    const storage = new FakeStorage();
    const person: Outfit = { ...DEFAULT_OUTFIT, name: 'ミライ', topStyle: 'dress' };
    saveOutfit(person, storage);
    const roster = loadRoster(storage);
    expect(roster.entries).toHaveLength(1);
    const back = decodeSeed(currentEntry(roster).seed)!;
    expect(back.name).toBe('ミライ');
    expect(back.topStyle).toBe('dress');
    expect(encodeSeed(back)).toBe(encodeSeed(person));
    // the migration is persisted: a second load is the same roster
    expect(loadRoster(storage)).toEqual(roster);
  });

  it('a fresh device starts with one default person', () => {
    const roster = loadRoster(new FakeStorage());
    expect(roster.entries).toHaveLength(1);
    const back = decodeSeed(currentEntry(roster).seed)!;
    expect(encodeSeed(back)).toBe(encodeSeed(DEFAULT_OUTFIT));
  });

  it('upsertCurrent follows the current person (autosave)', () => {
    const storage = new FakeStorage();
    const roster = loadRoster(storage);
    const renamed = encodeSeed({ ...DEFAULT_OUTFIT, name: '改名後' });
    const next = upsertCurrent(roster, renamed, 1234);
    expect(next.entries).toHaveLength(1);
    expect(next.currentId).toBe(roster.currentId);
    expect(decodeSeed(currentEntry(next).seed)!.name).toBe('改名後');
    expect(currentEntry(next).updatedAt).toBe(1234);
  });

  it('addEntry keeps the old person and switches to the new one', () => {
    const roster = loadRoster(new FakeStorage());
    const seedB = encodeSeed({ ...DEFAULT_OUTFIT, name: '二人目' });
    const next = addEntry(roster, seedB, 2000)!;
    expect(next.entries).toHaveLength(2);
    expect(decodeSeed(currentEntry(next).seed)!.name).toBe('二人目');
    expect(next.entries.some((e) => e.id === roster.currentId)).toBe(true);
  });

  it('removeEntry: removing another person keeps current; removing current falls back', () => {
    let roster = loadRoster(new FakeStorage());
    roster = addEntry(roster, encodeSeed({ ...DEFAULT_OUTFIT, name: 'B' }), 2000)!;
    const [first, second] = roster.entries;
    const keptCurrent = removeEntry(roster, first.id);
    expect(keptCurrent.currentId).toBe(second.id);
    expect(keptCurrent.entries).toHaveLength(1);
    const fellBack = removeEntry(roster, second.id);
    expect(fellBack.currentId).toBe(first.id);
  });

  it('removeEntry: removing the last person leaves a fresh default person', () => {
    const roster = loadRoster(new FakeStorage());
    const next = removeEntry(roster, roster.currentId);
    expect(next.entries).toHaveLength(1);
    const back = decodeSeed(currentEntry(next).seed)!;
    expect(encodeSeed(back)).toBe(encodeSeed(DEFAULT_OUTFIT));
  });

  it('renameEntry renames any entry through its seed', () => {
    let roster = loadRoster(new FakeStorage());
    roster = addEntry(roster, encodeSeed({ ...DEFAULT_OUTFIT, name: 'B' }), 2000)!;
    const other = roster.entries.find((e) => e.id !== roster.currentId)!;
    const next = renameEntry(roster, other.id, '新しい名前', 3000);
    expect(next).not.toBeNull();
    const renamed = next!.entries.find((e) => e.id === other.id)!;
    expect(decodeSeed(renamed.seed)!.name).toBe('新しい名前');
    expect(renameEntry(roster, 'no-such-id', 'x')).toBeNull();
  });

  it('sanitizeRoster drops undecodable entries and duplicate ids', () => {
    const good = makeEntry(encodeSeed(DEFAULT_OUTFIT), 1, 'a');
    const roster = sanitizeRoster({
      entries: [
        good,
        { id: 'a', seed: encodeSeed({ ...DEFAULT_OUTFIT, name: 'dup' }), updatedAt: 2 },
        { id: 'b', seed: 'FR9-nonsense', updatedAt: 3 },
        { id: 'c', seed: 42, updatedAt: 4 },
        'garbage',
      ],
      currentId: 'b',
    });
    expect(roster).not.toBeNull();
    expect(roster!.entries).toHaveLength(1);
    expect(roster!.currentId).toBe('a'); // 'b' did not survive: fall back
    expect(sanitizeRoster(null)).toBeNull();
    expect(sanitizeRoster({ entries: [] })).toBeNull();
  });

  it('preserves the previous look through restore, editing, reload and a repeated import', () => {
    const storage = new FakeStorage();
    const source = { ...DEFAULT_OUTFIT, name: 'Mirai', topColor: '#ff8fab' };
    saveOutfit(source, storage);
    const store = new RosterStore(storage);
    const original = store.load().roster;
    const incoming = { ...source, topColor: '#ffffff' };
    const restored = restoreEntry(original, incoming)!;
    expect(restored.currentId).not.toBe(original.currentId);
    expect(currentEntry(restored).seed).toBe(encodeSeed(incoming));
    expect(restoreEntry(restored, incoming)).toBe(restored);
    const edited = { ...incoming, name: 'Renamed' };
    expect(store.save(upsertCurrent(restored, encodeSeed(edited)))).toBe('saved');
    const recalled = restoreEntry(loadRoster(storage), source)!;
    expect(recalled.currentId).toBe(original.currentId);
    expect(currentEntry(recalled)).toEqual(currentEntry(original));
    expect(recalled.entries).toHaveLength(2);
    expect(recalled.entries.find(e => e.id === restored.currentId)?.seed).toBe(encodeSeed(edited));
  });

  it('reuses a migrated entry even when the incoming seed has a newer version', () => {
    const legacy = seedFromBytes('FR4-', v4BytesOf(DEFAULT_OUTFIT));
    const roster = { entries: [makeEntry(legacy, 1, 'old')], currentId: 'old' };
    expect(restoreEntry(roster, decodeSeed(legacy)!)).toBe(roster);
  });

  it('refuses new entries at capacity but still restores existing snapshots', () => {
    const entries = Array.from({ length: MAX_ROSTER_ENTRIES + 5 }, (_, i) =>
      makeEntry(encodeSeed(DEFAULT_OUTFIT), i + 1, `e${i}`),
    );
    const roster = sanitizeRoster({ entries, currentId: 'e0' })!;
    expect(roster.entries).toHaveLength(MAX_ROSTER_ENTRIES);
    const before = structuredClone(roster);
    const extra = { ...DEFAULT_OUTFIT, name: '新入り' };
    expect(addEntry(roster, encodeSeed(extra))).toBeNull();
    expect(restoreEntry(roster, extra)).toBeNull();
    expect(restoreEntry(roster, DEFAULT_OUTFIT)).toBe(roster);
    expect(roster).toEqual(before);
  });
});

describe('lineage (on-device edit history)', () => {
  const seedA = encodeSeed({ ...DEFAULT_OUTFIT, name: 'A子' });
  const seedB = encodeSeed({ ...DEFAULT_OUTFIT, name: 'B子' });

  it('records and loads events, blend parents included', () => {
    const storage = new FakeStorage();
    recordLineage({ at: 1, kind: 'create', seed: seedA, name: 'A子' }, storage);
    const events = recordLineage(
      { at: 2, kind: 'blend', seed: encodeSeed(DEFAULT_OUTFIT), parents: [seedA, seedB] },
      storage,
    );
    expect(events).toHaveLength(2);
    expect(loadLineage(storage)).toEqual(events);
    expect(events[1].parents).toEqual([seedA, seedB]);
  });

  it('sanitizeLineage drops events that cannot be traced to a person', () => {
    const good: LineageEvent = { at: 1, kind: 'create', seed: seedA };
    const out = sanitizeLineage([
      good,
      { at: 2, kind: 'restore', seed: 'FR9-nonsense' },
      { at: 3, kind: 'blend', seed: seedA }, // parents missing
      { at: 4, kind: 'blend', seed: seedA, parents: [seedA, 'FR9-nonsense'] },
      { at: 5, kind: 'teleport', seed: seedA },
      { at: 'now', kind: 'create', seed: seedA },
      { at: 6, kind: 'restore', seed: seedA, parents: [seedA, seedB] }, // parents off-kind: dropped field, event kept
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual(good);
    expect(out[1].kind).toBe('restore');
    expect(out[1].parents).toBeUndefined();
  });

  it('caps the history at the newest events', () => {
    const storage = new FakeStorage();
    let events: LineageEvent[] = [];
    for (let i = 0; i < MAX_LINEAGE_EVENTS + 10; i++) {
      events = recordLineage({ at: i, kind: 'create', seed: seedA }, storage);
    }
    expect(events).toHaveLength(MAX_LINEAGE_EVENTS);
    expect(events[events.length - 1].at).toBe(MAX_LINEAGE_EVENTS + 9);
    expect(loadLineage(storage)).toHaveLength(MAX_LINEAGE_EVENTS);
  });
});

describe('lineage never enters an artifact', () => {
  it('the artifact-path sources do not reference the lineage at all', () => {
    const root = join(__dirname, '..');
    for (const file of ['src/seed.ts', 'src/share.ts', 'src/cardseed.ts', 'src/export3d.ts']) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text.toLowerCase(), `${file} must not know the lineage exists`).not.toContain('lineage');
    }
    // and the lineage module itself imports only outfit/seed
    // and the (pure, non-artifact) mutation vocabulary — it has
    // no path into the artifact builders.
    const lineage = readFileSync(join(root, 'src/lineage.ts'), 'utf8');
    expect(lineage).not.toMatch(/from '\.\/(share|export3d|cardseed)'/);
  });

  it('a blended person’s seed and card carry the person only — no parents', () => {
    const a = { ...DEFAULT_CHARACTER, skinTone: 0.15, height: 1.9 };
    const b = { ...DEFAULT_CHARACTER, skinTone: 0.9, height: 1.52 };
    const child: Outfit = {
      ...DEFAULT_OUTFIT,
      name: '',
      character: synthesizeCharacter(a, b, 42),
    };
    const seed = encodeSeed(child);
    const back = decodeSeed(seed)!;
    expect(back.name).toBe('');
    expect(encodeSeed(back)).toBe(seed); // exact at the encoded level
    expect(JSON.stringify(back)).not.toContain('parents');
    // the card path: embed -> extract -> decode is the same person
    const png = new Uint8Array(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64',
      ),
    );
    const embedded = embedSeedInPng(png, seed)!;
    expect(extractSeedFromPng(embedded)).toBe(seed);
    expect(decodeSeed(extractSeedFromPng(embedded)!)).toEqual(back);
  });
});
