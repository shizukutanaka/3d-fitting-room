import { describe, expect, it } from 'vitest';
import {
  LOOKS_MAX,
  LOOKS_STORAGE_KEY,
  LookComparison,
  changeLooks,
  exportLooks,
  exportReadableLooks,
  loadLookShelf,
  loadLooks,
  lookOf,
  planLookRestore,
  sameLook,
  sameVisibleLook,
  sanitizeLook,
  sanitizeLooks,
} from '../src/looks';
import { DEFAULT_OUTFIT, type Outfit } from '../src/outfit';
import { MAX_BACKUP_BYTES } from '../src/peopleBackup';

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

const dressed: Outfit = {
  ...DEFAULT_OUTFIT,
  name: 'ミライ',
  topStyle: 'blouse',
  topColor: '#b03050',
  outerStyle: 'coat',
  outerColor: '#2c3a55',
  bottomStyle: 'skirtLong',
  bottomColor: '#5b4a68',
  shoeStyle: 'boots',
  shoeColor: '#26262b',
  hat: 'beanie',
  glasses: 'round',
  accessory: 'bag',
  pose: 'wave',
};

describe('fitting comparison', () => {
  it('keeps the original across multiple edits and lets the wearer switch both ways', () => {
    const comparison = new LookComparison(DEFAULT_OUTFIT);
    expect(comparison.target(DEFAULT_OUTFIT)).toBeNull();
    comparison.record({ ...DEFAULT_OUTFIT, topStyle: 'blouse' });
    comparison.record(dressed);
    const original = comparison.target(dressed);
    expect(original).toEqual({ side: 'original', look: lookOf(DEFAULT_OUTFIT) });
    const wearingOriginal = { ...dressed, ...original!.look };
    expect(wearingOriginal).toEqual({ ...DEFAULT_OUTFIT, name: dressed.name, pose: dressed.pose });
    comparison.record(wearingOriginal);
    expect(comparison.target(wearingOriginal)).toEqual({ side: 'trial', look: lookOf(dressed) });
    comparison.record(dressed);
    expect(comparison.target(dressed)).toEqual(original);
  });

  it('replaces the trial, not the original, after further edits or undo', () => {
    const comparison = new LookComparison(dressed);
    comparison.record(DEFAULT_OUTFIT);
    const edited = { ...DEFAULT_OUTFIT, shoeStyle: 'boots' } as const;
    comparison.record(edited);
    comparison.record(dressed);
    expect(comparison.target(dressed)?.look).toEqual(lookOf(edited));
    expect(new LookComparison(dressed).target(dressed)).toBeNull();
  });

  it('does not offer a comparison for a pose or hidden garment change alone', () => {
    const original = { ...DEFAULT_OUTFIT, topStyle: 'dressLong' } as const;
    const changed = { ...original, pose: 'wave', outerColor: '#26262b', bottomStyle: 'pants', bottomColor: '#ffd166' } as const;
    const comparison = new LookComparison(original);
    comparison.record(changed);
    expect(comparison.target(changed)).toBeNull();
    const trial = { ...changed, topStyle: 'tee' } as const;
    comparison.record(trial);
    expect(comparison.target(trial)?.look).toEqual(lookOf(original));
    expect(comparison.target(original)?.look).toEqual(lookOf(trial));
  });
});

describe('undo a saved look change', () => {
  function setup(type: 'delete' | 'replace', size = 1) {
    const storage = new FakeStorage();
    for (let i = 0; i < size; i++) {
      changeLooks({ type: 'save', name: 'Weekend', look: lookOf(dressed) }, storage);
    }
    const before = loadLooks(storage);
    const entry = before[Math.floor(size / 2)];
    const result = changeLooks(type === 'delete' ? { type, entry } : { type, entry, look: lookOf(DEFAULT_OUTFIT) }, storage);
    if (result.status === 'error' || !result.undo) throw Error(result.status);
    expect(result.undo).toMatchObject({ type, entry });
    return { storage, before, undo: result.undo };
  }

  it.each(['delete', 'replace'] as const)('restores the exact same-name row and order at capacity after %s', type => {
    const { storage, before, undo } = setup(type, LOOKS_MAX);
    expect(undo.restore()).toEqual({ status: 'saved', looks: before });
    expect(undo.restore().status).toBe('changed');
    expect(loadLooks(storage)).toEqual(before);
  });

  it.each(['delete', 'replace'] as const)('does not roll back a later write or cleared storage after %s', type => {
    const { storage, undo } = setup(type);
    const save = changeLooks({ type: 'save', name: 'Other tab', look: lookOf(dressed) }, storage);
    expect(save).not.toHaveProperty('undo');
    const latest = storage.getItem(LOOKS_STORAGE_KEY);
    expect(undo.restore().status).toBe('changed');
    expect(storage.getItem(LOOKS_STORAGE_KEY)).toBe(latest);
    storage.clear();
    expect(undo.restore().status).toBe('changed');
    expect(storage.length).toBe(0);
  });

  it('can retry restoring the only deleted look after a storage failure', () => {
    const { storage, before, undo } = setup('delete');
    const write = storage.setItem;
    storage.setItem = () => { throw Error('quota'); };
    expect(undo.restore().status).toBe('error');
    expect(loadLooks(storage)).toEqual([]);
    storage.setItem = write;
    expect(undo.restore().status).toBe('saved');
    expect(loadLooks(storage)).toEqual(before);
  });
});

describe('named look backups', () => {
  const save = (storage: Storage, name: string, person = dressed) =>
    changeLooks({ type: 'save', name, look: lookOf(person) }, storage);
  function backup(...names: string[]): string {
    const storage = new FakeStorage();
    for (const name of names) save(storage, name);
    return exportLooks(storage)!;
  }

  it('writes only labels and clothing, and restores a full shelf in order with fresh IDs', () => {
    const from = new FakeStorage();
    const to = new FakeStorage();
    expect(exportLooks(from)).toBeNull();
    for (let i = 0; i < LOOKS_MAX; i++) save(from, String(i) + '秋'.repeat(20));
    const file = exportLooks(from)!;
    expect(new Blob([file]).size).toBeLessThan(MAX_BACKUP_BYTES);
    expect(JSON.parse(file).looks).toEqual(loadLooks(from).map(({ name, look }) => ({ name, look })));
    const plan = planLookRestore(file, to);
    expect(plan.status).toBe('ready');
    if (plan.status !== 'ready') return;
    expect(to.length).toBe(0);
    expect(plan.commit().status).toBe('saved');
    expect(exportLooks(to)).toBe(file);
    const ids = new Set(loadLooks(from).map(e => e.id));
    expect(loadLooks(to).every(e => !ids.has(e.id))).toBe(true);
    expect(planLookRestore(file, to)).toEqual({ status: 'unchanged', skipped: 0 });
  });

  it('keeps same-name variants and intentional copies without duplicating them on repeat', () => {
    const to = new FakeStorage();
    save(to, 'Autumn', DEFAULT_OUTFIT);
    save(to, 'Autumn');
    const before = loadLooks(to);
    const file = backup('Autumn', 'Autumn', 'Winter');
    const plan = planLookRestore(file, to);
    expect(plan.status).toBe('ready');
    if (plan.status !== 'ready') return;
    expect(plan.additions.map(e => e.name)).toEqual(['Winter', 'Autumn']);
    expect(plan.commit().status).toBe('saved');
    expect(loadLooks(to).slice(2)).toEqual(before);
    expect(planLookRestore(file, to).status).toBe('unchanged');
  });

  it('rejects an invalid format or count and backups with no readable looks', () => {
    const to = new FakeStorage();
    const good = { name: 'A', look: lookOf(dressed) };
    for (const file of [
      '{', 'null', '{"format":"fitting-room.people.v1"}',
      ...[[], Array(LOOKS_MAX + 1).fill(good), [good, ...Array(LOOKS_MAX).fill(null)],
        [null, { ...good, name: ' ' }, { ...good, look: {} }, { ...good, look: { ...good.look, hat: 'unknown' } }],
      ].map(looks => JSON.stringify({ format: LOOKS_STORAGE_KEY, looks })),
    ]) expect(planLookRestore(file, to).status).toBe('invalid');
    expect(to.length).toBe(0);
  });

  it('previews only intact rows, requires confirmation and never substitutes default clothing', () => {
    const to = new FakeStorage();
    save(to, 'A');
    const before = to.getItem(LOOKS_STORAGE_KEY);
    const good = { name: 'A', look: lookOf(dressed) };
    const looks = [
      null, good, { ...good, name: ' ' }, { ...good, look: {} }, { ...good, name: 'B' },
      { ...good, look: { ...good.look, hat: 'unknown' } }, good,
    ];
    const file = JSON.stringify({ format: LOOKS_STORAGE_KEY, looks });
    const plan = planLookRestore(file, to);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.skipped).toBe(4);
    expect(plan.additions).toEqual([{ ...good, name: 'B' }, good]);
    expect(plan.commit().status).toBe('error');
    expect(plan.commit(new Set()).status).toBe('error');
    expect(plan.commit(new Set([4])).status).toBe('error');
    expect(to.getItem(LOOKS_STORAGE_KEY)).toBe(before);
    expect(plan.commit(new Set([1])).status).toBe('saved');
    expect(loadLooks(to).map(e => e.name)).toEqual(['A', 'A']);
    expect(plan.commit(new Set([0])).status).toBe('changed');
    const again = planLookRestore(file, to);
    if (again.status !== 'ready') throw Error(again.status);
    expect(again.additions).toEqual([{ ...good, name: 'B' }]);
    expect(again.commit(new Set([0])).status).toBe('saved');
    expect(planLookRestore(file, to)).toEqual({ status: 'unchanged', skipped: 4 });
  });

  it('accepts only explicit selections that fit after matching existing looks', () => {
    const to = new FakeStorage();
    for (let i = 0; i < LOOKS_MAX - 1; i++) save(to, String(i));
    const before = to.getItem(LOOKS_STORAGE_KEY);
    const file = backup('0', 'A', 'B', 'C');
    const plan = planLookRestore(file, to);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.capacity).toBe(1);
    expect(plan.additions.map(l => l.name)).toEqual(['C', 'B', 'A']);
    expect(plan.commit().status).toBe('error');
    for (const indices of [[], [0, 1], [3]]) expect(plan.commit(new Set(indices)).status).toBe('error');
    expect(to.getItem(LOOKS_STORAGE_KEY)).toBe(before);
    const existing = loadLooks(to);
    expect(plan.commit(new Set([1])).status).toBe('saved');
    expect(loadLooks(to)[0].name).toBe('B');
    expect(loadLooks(to).slice(1)).toEqual(existing);
    expect(planLookRestore(file, to)).toEqual({ status: 'full', skipped: 0 });
  });

  it('selects same-name variants by row and refuses a stale confirmation', () => {
    const from = new FakeStorage();
    const to = new FakeStorage();
    save(from, 'Autumn', DEFAULT_OUTFIT);
    save(from, 'Autumn');
    const file = exportLooks(from)!;
    const plan = planLookRestore(file, to);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.commit(new Set([1])).status).toBe('saved');
    expect(plan.commit(new Set([0])).status).toBe('changed');
    expect(loadLooks(to).map(e => e.look)).toEqual([lookOf(DEFAULT_OUTFIT)]);
    const again = planLookRestore(file, to);
    if (again.status !== 'ready') throw Error(again.status);
    expect(again.additions).toEqual([{ name: 'Autumn', look: lookOf(dressed) }]);
  });

  it('preserves other tab changes, unreadable storage and prior looks on write failure', () => {
    const file = backup('A');
    const to = new FakeStorage();
    const stale = planLookRestore(file, to);
    save(to, 'B');
    const before = to.getItem(LOOKS_STORAGE_KEY);
    expect(stale.status === 'ready' && stale.commit().status).toBe('changed');
    expect(to.getItem(LOOKS_STORAGE_KEY)).toBe(before);
    const retry = planLookRestore(file, to);
    to.setItem = () => { throw new Error('quota'); };
    expect(retry.status === 'ready' && retry.commit().status).toBe('error');
    expect(to.getItem(LOOKS_STORAGE_KEY)).toBe(before);
    const broken = new FakeStorage();
    broken.setItem(LOOKS_STORAGE_KEY, '[null]');
    expect(planLookRestore(file, broken).status).toBe('error');
    expect(broken.getItem(LOOKS_STORAGE_KEY)).toBe('[null]');
  });
});

describe('looks (saved clothing combinations)', () => {
  it('lookOf carries only the clothing — never the person, name or pose', () => {
    const look = lookOf(dressed);
    expect(look).toEqual({
      topStyle: 'blouse',
      topColor: '#b03050',
      outerStyle: 'coat',
      outerColor: '#2c3a55',
      bottomStyle: 'skirtLong',
      bottomColor: '#5b4a68',
      shoeStyle: 'boots',
      shoeColor: '#26262b',
      hat: 'beanie',
      glasses: 'round',
      accessory: 'bag',
    });
    expect('character' in look).toBe(false);
    expect('name' in look).toBe(false);
    expect('pose' in look).toBe(false);
  });

  it('applying a look to another person changes only their clothes', () => {
    const other: Outfit = { ...DEFAULT_OUTFIT, name: 'そら', pose: 'cheer' };
    const applied: Outfit = { ...other, ...lookOf(dressed) };
    expect(applied.name).toBe('そら');
    expect(applied.pose).toBe('cheer');
    expect(applied.character).toEqual(other.character);
    expect(applied.topStyle).toBe('blouse');
    expect(applied.outerStyle).toBe('coat');
  });

  it('sanitizeLook rejects off-catalog values toward the defaults', () => {
    const look = sanitizeLook({
      topStyle: 'tuxedo',
      outerStyle: 'coat',
      outerColor: '#000000',
      bottomStyle: 'skirtLong',
    });
    expect(look.topStyle).toBe(DEFAULT_OUTFIT.topStyle);
    expect(look.outerStyle).toBe('coat');
    expect(look.outerColor).toBe(DEFAULT_OUTFIT.outerColor);
    expect(look.bottomStyle).toBe('skirtLong');
    expect(sanitizeLook(null)).toEqual(lookOf(DEFAULT_OUTFIT));
    expect(sanitizeLook('nope')).toEqual(lookOf(DEFAULT_OUTFIT));
  });

  it('sameLook compares every clothing field', () => {
    const a = lookOf(dressed);
    expect(sameLook(a, { ...a })).toBe(true);
    expect(sameLook(a, { ...a, outerStyle: 'none' })).toBe(false);
    expect(sameLook(a, { ...a, shoeColor: '#ffffff' })).toBe(false);
    expect(sameLook(a, { ...a, hat: 'cap' })).toBe(false);
  });

  it('save/load round-trips the look list through storage', () => {
    const storage = new FakeStorage();
    changeLooks({ type: 'save', name: '雨の日', look: lookOf(dressed) }, storage);
    changeLooks({ type: 'save', name: 'おでかけ', look: lookOf(DEFAULT_OUTFIT) }, storage);
    const back = loadLooks(storage);
    expect(back.map((l) => l.name)).toEqual(['おでかけ', '雨の日']);
    expect(back[1].look).toEqual(lookOf(dressed));
    expect(loadLooks(new FakeStorage())).toEqual([]);
  });

  it('refuses to evict even the oldest look and makes room only for the selected deletion', () => {
    const storage = new FakeStorage();
    const save = () => changeLooks({ type: 'save', name: 'same name', look: lookOf(dressed) }, storage);
    for (let i = 0; i < LOOKS_MAX; i++) expect(save().status).toBe('saved');
    const before = loadLooks(storage);
    const raw = storage.getItem(LOOKS_STORAGE_KEY);
    expect(save().status).toBe('full');
    expect(storage.getItem(LOOKS_STORAGE_KEY)).toBe(raw);
    const entry = before[1];
    expect(changeLooks({ type: 'delete', entry }, storage).status).toBe('deleted');
    expect(loadLooks(storage)).toEqual(before.filter(l => l.id !== entry.id));
    expect(save().status).toBe('saved');
    expect(loadLooks(storage)).toHaveLength(LOOKS_MAX);
  });

  it('replaces just the confirmed same-name look at capacity and keeps its identity', () => {
    const storage = new FakeStorage();
    for (let i = 0; i < LOOKS_MAX; i++) {
      changeLooks({ type: 'save', name: 'Weekend', look: lookOf(dressed) }, storage);
    }
    const before = loadLooks(storage);
    const entry = before[12];
    const look = lookOf(DEFAULT_OUTFIT);
    expect(changeLooks({ type: 'replace', entry, look }, storage).status).toBe('saved');
    const [updated, ...others] = loadLooks(storage);
    expect(updated).toMatchObject({ id: entry.id, name: entry.name, look });
    expect(others).toEqual(before.filter(item => item.id !== entry.id));
  });

  it('refuses stale replacement or deletion after another tab updates or removes the target', () => {
    const storage = new FakeStorage();
    const look = lookOf(DEFAULT_OUTFIT);
    changeLooks({ type: 'save', name: 'Original', look }, storage);
    const [entry] = loadLooks(storage);
    changeLooks({ type: 'save', name: 'Other', look }, storage);
    changeLooks({ type: 'replace', entry, look: lookOf(dressed) }, storage);
    const before = storage.getItem(LOOKS_STORAGE_KEY);
    expect(changeLooks({ type: 'replace', entry, look }, storage).status).toBe('changed');
    expect(changeLooks({ type: 'delete', entry }, storage).status).toBe('changed');
    expect(storage.getItem(LOOKS_STORAGE_KEY)).toBe(before);
    const [updated, other] = loadLooks(storage);
    expect(other.name).toBe('Other');
    changeLooks({ type: 'delete', entry: updated }, storage);
    expect(changeLooks({ type: 'replace', entry: updated, look }, storage).status).toBe('changed');
    expect(loadLooks(storage)).toEqual([other]);
  });

  it('does not offer replacement for changes missing from the visual summary', () => {
    const look = lookOf(DEFAULT_OUTFIT);
    expect(sameVisibleLook(look, { ...look, outerColor: '#26262b', bottomColor: '#ffd166' })).toBe(true);
    expect(sameVisibleLook(look, { ...look, shoeColor: '#ffffff' })).toBe(false);
  });

  it('does not report success on storage failure or overwrite unreadable data', () => {
    const storage = new FakeStorage();
    const save = () => changeLooks({ type: 'save', name: 'new', look: lookOf(dressed) }, storage);
    storage.setItem(LOOKS_STORAGE_KEY, 'broken');
    expect(save().status).toBe('error');
    expect(storage.getItem(LOOKS_STORAGE_KEY)).toBe('broken');
    storage.clear();
    save();
    const before = loadLooks(storage);
    storage.setItem = () => { throw new Error('Quota exceeded'); };
    expect(save().status).toBe('error');
    expect(changeLooks({ type: 'delete', entry: before[0] }, storage).status).toBe('error');
    expect(changeLooks({ type: 'replace', entry: before[0], look: lookOf(DEFAULT_OUTFIT) }, storage).status).toBe('error');
    expect(loadLooks(storage)).toEqual(before);
  });

  it('sanitizeLooks drops nameless and duplicate entries and sanitizes looks', () => {
    const good = { id: 'keep', name: 'keep', look: lookOf(dressed), updatedAt: 5 };
    const raw = [
      good,
      { ...good, name: 'duplicate id' },
      { id: 'x1', name: '   ', look: lookOf(dressed), updatedAt: 9 },
      { id: 'x2', name: 'off-list', look: { topStyle: 'tuxedo' }, updatedAt: 9 },
      'garbage',
      null,
    ];
    const out = sanitizeLooks(raw);
    expect(out.map((l) => l.name)).toEqual(['off-list', 'keep']);
    expect(out[0].look.topStyle).toBe(DEFAULT_OUTFIT.topStyle);
    expect(sanitizeLooks('nope')).toEqual([]);
    expect(sanitizeLooks(null)).toEqual([]);
  });

  it('can preview a hand-edited look but never presents a default substitute as saved', () => {
    const storage = new FakeStorage();
    const looks = [{ id: 'edited', name: '手編集', look: lookOf(dressed), updatedAt: 42 }];
    storage.setItem(
      'fitting-room.looks.v1',
      JSON.stringify(looks).replace('coat', 'spacesuit'),
    );
    const back = sanitizeLooks(JSON.parse(storage.getItem(LOOKS_STORAGE_KEY)!));
    expect(back).toHaveLength(1);
    expect(back[0].look.outerStyle).toBe(DEFAULT_OUTFIT.outerStyle);
    expect(back[0].look.bottomStyle).toBe('skirtLong');
    expect(loadLookShelf(storage)).toEqual({ looks: [], incomplete: true });
    expect(loadLooks(storage)).toEqual([]);
  });
});

describe('incomplete saved looks', () => {
  const good = { id: 'ok', name: '雨の日', look: lookOf(dressed), updatedAt: 10 };
  const backup = exportReadableLooks([good])!;

  it.each([
    { ...good.look, hat: 'future' },
    { ...good.look, topColor: '#abcdef' },
    { ...good.look, glasses: undefined },
    { ...good.look, futureLayer: 'cape' },
    null,
  ])('never rewrites unsupported clothing: %j', look => {
    const storage = new FakeStorage();
    const before = JSON.stringify([good, { ...good, id: 'unknown', look }]);
    storage.setItem(LOOKS_STORAGE_KEY, before);
    const shelf = loadLookShelf(storage);
    expect(shelf).toEqual({ incomplete: true, looks: [good] });
    expect(changeLooks({ type: 'save', name: 'new', look: good.look }, storage).status).toBe('error');
    expect(changeLooks({ type: 'replace', entry: good, look: lookOf(DEFAULT_OUTFIT) }, storage).status).toBe('error');
    expect(changeLooks({ type: 'delete', entry: good }, storage).status).toBe('error');
    expect(planLookRestore(backup, storage).status).toBe('error');
    expect(() => exportLooks(storage)).toThrow();
    expect(exportReadableLooks(shelf.looks)).toBe(backup);
    expect(storage.getItem(LOOKS_STORAGE_KEY)).toBe(before);
  });

  it('exports only readable names and clothes and resumes normal saves after a complete read', () => {
    const storage = new FakeStorage();
    const other = { ...good, id: 'second', look: lookOf(DEFAULT_OUTFIT) };
    const before = JSON.stringify([null, good, { ...good, name: 'duplicate' }, other, { ...good, id: 'bad', name: '\0' }]);
    storage.setItem(LOOKS_STORAGE_KEY, before);
    const shelf = loadLookShelf(storage);
    expect(shelf.incomplete).toBe(true);
    const file = exportReadableLooks(shelf.looks)!;
    expect(JSON.parse(file).looks).toEqual([good, other].map(({ name, look }) => ({ name, look })));
    const to = new FakeStorage();
    const plan = planLookRestore(file, to);
    if (plan.status !== 'ready') throw Error(plan.status);
    expect(plan.commit().status).toBe('saved');
    expect(exportLooks(to)).toBe(file);
    expect(storage.getItem(LOOKS_STORAGE_KEY)).toBe(before);
    storage.setItem(LOOKS_STORAGE_KEY, JSON.stringify([good]));
    expect(loadLookShelf(storage).incomplete).toBe(false);
    expect(changeLooks({ type: 'delete', entry: good }, storage).status).toBe('deleted');
  });

  it('distinguishes empty storage from unreadable storage and never exports a blank list', () => {
    const storage = new FakeStorage();
    expect(loadLookShelf(storage)).toEqual({ looks: [], incomplete: false });
    for (const raw of ['[null]', '{', '{}']) {
      storage.setItem(LOOKS_STORAGE_KEY, raw);
      expect(loadLookShelf(storage)).toEqual({ looks: [], incomplete: true });
    }
    storage.getItem = () => { throw Error('blocked'); };
    expect(loadLookShelf(storage)).toEqual({ looks: [], incomplete: true });
    expect(exportReadableLooks([])).toBeNull();
  });
});
