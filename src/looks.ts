// Saved looks: named combinations of *clothing* — the fitting
// room's other save system, deliberately separate from the
// roster of people (roster.ts). A look is only the clothes: no
// character, no name of a person, no pose. Applying one re-dresses
// whoever is on stage in one tap, which is the fitting room's
// core loop (DESIGN.md §21). The list lives in localStorage;
// exporting a backup is an explicit, local download.

import { selectedAdditions } from './backupSelection';
import {
  DEFAULT_OUTFIT,
  isDress,
  sanitizeName,
  sanitizeOutfit,
  type AccessoryId,
  type BottomStyle,
  type GlassesId,
  type HatId,
  type OuterStyle,
  type Outfit,
  type ShoeStyle,
  type TopStyle,
} from './outfit';

/** The clothing fields of an outfit — everything a look carries. */
export interface Look {
  topStyle: TopStyle;
  topColor: string;
  outerStyle: OuterStyle;
  outerColor: string;
  bottomStyle: BottomStyle;
  bottomColor: string;
  shoeStyle: ShoeStyle;
  shoeColor: string;
  hat: HatId;
  glasses: GlassesId;
  accessory: AccessoryId;
}

export interface SavedLook {
  id: string;
  /** The look's own name, given by the user ("rainy day", "the
   *  red one"…). Sanitized with the same rules as a person's
   *  display name (outfit.ts sanitizeName). */
  name: string;
  look: Look;
  updatedAt: number;
}

export const LOOKS_STORAGE_KEY = 'fitting-room.looks.v1';
/** Saving at capacity must never evict a look without permission. */
export const LOOKS_MAX = 30;

let idCounter = 0;

/** A process-unique look id. Bookkeeping only — the look itself
 *  is the data, exactly like roster entry ids (roster.ts). */
export function makeLookId(): string {
  idCounter += 1;
  return `l${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.floor(
    Math.random() * 0xffffff,
  ).toString(36)}`;
}

/** Extract the clothing of an outfit as a look. */
export function lookOf(outfit: Outfit): Look {
  return {
    topStyle: outfit.topStyle,
    topColor: outfit.topColor,
    outerStyle: outfit.outerStyle,
    outerColor: outfit.outerColor,
    bottomStyle: outfit.bottomStyle,
    bottomColor: outfit.bottomColor,
    shoeStyle: outfit.shoeStyle,
    shoeColor: outfit.shoeColor,
    hat: outfit.hat,
    glasses: outfit.glasses,
    accessory: outfit.accessory,
  };
}

/** Validate unknown data into a look. The values pass through
 *  sanitizeOutfit (merged over the defaults), so a stored or
 *  hand-edited look can only ever name catalog values — the same
 *  gate every other state path uses. */
export function sanitizeLook(raw: unknown): Look {
  const merged =
    typeof raw === 'object' && raw !== null
      ? { ...DEFAULT_OUTFIT, ...(raw as Record<string, unknown>) }
      : { ...DEFAULT_OUTFIT };
  return lookOf(sanitizeOutfit(merged));
}

/** Whether two looks dress identically (the before/after compare
 *  and the change tracking in main.ts key on this). */
export function sameLook(a: Look, b: Look): boolean {
  return (
    a.topStyle === b.topStyle &&
    a.topColor === b.topColor &&
    a.outerStyle === b.outerStyle &&
    a.outerColor === b.outerColor &&
    a.bottomStyle === b.bottomStyle &&
    a.bottomColor === b.bottomColor &&
    a.shoeStyle === b.shoeStyle &&
    a.shoeColor === b.shoeColor &&
    a.hat === b.hat &&
    a.glasses === b.glasses &&
    a.accessory === b.accessory
  );
}

/** Ignore hidden layers for comparisons, not for storage or backups. */
export function sameVisibleLook(a: Look, b: Look): boolean {
  const visible = { ...b };
  if (b.outerStyle === 'none') visible.outerColor = a.outerColor;
  if (isDress(b.topStyle)) visible.bottomStyle = a.bottomStyle;
  if (isDress(b.topStyle) || b.bottomStyle === 'none') visible.bottomColor = a.bottomColor;
  return sameLook(a, visible);
}

/** An optional fitting session, independent of the saved shelf and undo. */
export class LookComparison {
  private readonly original: Look;
  private trial: Look | null = null;

  constructor(outfit: Outfit) {
    this.original = lookOf(outfit);
  }

  record(outfit: Outfit): void {
    if (!sameVisibleLook(this.original, outfit)) this.trial = lookOf(outfit);
  }

  target(current: Outfit): { side: 'original' | 'trial'; look: Look } | null {
    if (!sameVisibleLook(this.original, current)) return { side: 'original', look: this.original };
    return this.trial && { side: 'trial', look: this.trial };
  }
}

function catalogLook(raw: unknown): Look | null {
  if (!raw || typeof raw !== 'object') return null;
  const look = sanitizeLook(raw);
  if (Object.keys(raw).length !== Object.keys(look).length || !sameLook(look, raw as Look)) return null;
  return look;
}

/** Reject substitutions when reading the shelf; preserve the lenient sanitizer for previews. */
export function sanitizeLooks(raw: unknown, decode: (value: unknown) => Look | null = sanitizeLook): SavedLook[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SavedLook[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== 'string' || !e.id || seen.has(e.id)) continue;
    if (typeof e.name !== 'string' || !sanitizeName(e.name)) continue;
    const look = decode(e.look);
    if (!look) continue;
    seen.add(e.id);
    out.push({
      id: e.id,
      name: e.name,
      look,
      updatedAt: typeof e.updatedAt === 'number' && Number.isFinite(e.updatedAt) ? e.updatedAt : 0,
    });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out.slice(0, LOOKS_MAX);
}

function parseShelf(raw: string | null) {
  const parsed: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Invalid look list');
  const looks = sanitizeLooks(parsed, catalogLook);
  return { looks, incomplete: looks.length !== parsed.length };
}

function completeLooks(raw: string | null): SavedLook[] {
  const { looks, incomplete } = parseShelf(raw);
  if (incomplete) throw new Error('Incomplete look list');
  return looks;
}

export function loadLookShelf(storage: Storage) {
  try {
    return parseShelf(storage.getItem(LOOKS_STORAGE_KEY));
  } catch {
    return { looks: [], incomplete: true };
  }
}

export function loadLooks(storage: Storage = localStorage): SavedLook[] {
  return loadLookShelf(storage).looks;
}

export type LookChange =
  | { type: 'save'; name: string; look: Look }
  | { type: 'replace'; entry: SavedLook; look: Look }
  | { type: 'delete'; entry: SavedLook };
export interface LookUndo {
  type: 'replace' | 'delete';
  entry: SavedLook;
  restore: () => LookRestoreResult;
}
export type LookResult =
  | { status: 'saved' | 'deleted' | 'full' | 'changed'; looks: SavedLook[]; undo?: LookUndo }
  | { status: 'error' };

/** Restore the exact prior order and timestamps only while this write is still current. */
function undoLookWrite(storage: Storage, before: string, after: string): LookRestoreResult {
  try {
    const looks = completeLooks(before);
    if (storage.getItem(LOOKS_STORAGE_KEY) !== after) return { status: 'changed' };
    storage.setItem(LOOKS_STORAGE_KEY, before);
    return { status: 'saved', looks };
  } catch {
    return { status: 'error' };
  }
}

/** Read again before writing: a different tab may have saved a look
 *  while this tab was open. Never treat a read failure as an empty list. */
export function changeLooks(change: LookChange, storage: Storage = localStorage): LookResult {
  try {
    const before = storage.getItem(LOOKS_STORAGE_KEY) ?? '[]';
    const looks = completeLooks(before);
    if (change.type === 'save') {
      if (looks.length >= LOOKS_MAX) return { status: 'full', looks };
      looks.unshift({ id: makeLookId(), name: change.name, look: change.look, updatedAt: Date.now() });
    } else {
      // An ID can survive a replacement. Only change the version the user saw.
      const { entry } = change;
      const index = looks.findIndex(l => l.id === entry.id);
      const stored = looks[index];
      if (!stored || stored.name !== entry.name || stored.updatedAt !== entry.updatedAt ||
          !sameLook(stored.look, entry.look)) return { status: 'changed', looks };
      looks.splice(index, 1);
      if (change.type === 'replace') {
        looks.unshift({ ...stored, look: change.look, updatedAt: Date.now() });
      }
    }
    const after = JSON.stringify(looks);
    storage.setItem(LOOKS_STORAGE_KEY, after);
    if (change.type === 'save') return { status: 'saved', looks };
    return {
      status: change.type === 'delete' ? 'deleted' : 'saved',
      looks,
      undo: { type: change.type, entry: change.entry, restore: () => undoLookWrite(storage, before, after) },
    };
  } catch {
    return { status: 'error' };
  }
}

const BACKUP_FORMAT = 'fitting-room.looks.v1';
type NamedLook = Pick<SavedLook, 'name' | 'look'>;

export function exportLooks(storage: Storage): string | null {
  return exportReadableLooks(completeLooks(storage.getItem(LOOKS_STORAGE_KEY)));
}

export function exportReadableLooks(looks: readonly SavedLook[]): string | null {
  if (!looks.length) return null;
  return JSON.stringify({
    format: BACKUP_FORMAT,
    looks: looks.map(({ name, look }) => ({ name: sanitizeName(name), look })),
  });
}

function decodeBackup(text: string): NamedLook[] | null {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (data?.format !== BACKUP_FORMAT || !Array.isArray(data.looks) ||
      !data.looks.length || data.looks.length > LOOKS_MAX) return null;
  const result: NamedLook[] = [];
  for (const item of data.looks) {
    const name = sanitizeName(item?.name);
    if (!name || name !== item.name || !item.look) return null;
    const look = catalogLook(item.look);
    if (!look) return null;
    result.push({ name, look });
  }
  return result;
}

type LookRestoreResult = { status: 'saved'; looks: SavedLook[] } | { status: 'changed' | 'error' };
type LookRestorePlan =
  | { status: 'invalid' | 'error' | 'unchanged' | 'full' }
  | {
      status: 'ready';
      additions: NamedLook[];
      capacity: number;
      commit: (selected?: ReadonlySet<number>) => LookRestoreResult;
    };

/** Confirm exactly the previewed additions or write nothing. */
export function planLookRestore(text: string, storage: Storage): LookRestorePlan {
  const incoming = decodeBackup(text);
  if (!incoming) return { status: 'invalid' };
  let snapshot: string | null;
  let existing: SavedLook[];
  try {
    snapshot = storage.getItem(LOOKS_STORAGE_KEY);
    existing = completeLooks(snapshot);
  } catch {
    return { status: 'error' };
  }

  const unmatched = existing.slice();
  const additions: NamedLook[] = [];
  for (const item of incoming) {
    const index = unmatched.findIndex(e => sanitizeName(e.name) === item.name && sameLook(e.look, item.look));
    if (index < 0) additions.push(item);
    else unmatched.splice(index, 1);
  }
  if (!additions.length) return { status: 'unchanged' };
  const capacity = LOOKS_MAX - existing.length;
  if (capacity <= 0) return { status: 'full' };
  return {
    status: 'ready',
    additions,
    capacity,
    commit(selected) {
      const chosen = selectedAdditions(additions, capacity, selected);
      if (!chosen) return { status: 'error' };
      try {
        if (storage.getItem(LOOKS_STORAGE_KEY) !== snapshot) return { status: 'changed' };
        const updatedAt = Date.now();
        const added = chosen.map(item => ({ ...item, id: makeLookId(), updatedAt }));
        const looks = [...added, ...existing];
        storage.setItem(LOOKS_STORAGE_KEY, JSON.stringify(looks));
        return { status: 'saved', looks };
      } catch {
        return { status: 'error' };
      }
    },
  };
}
