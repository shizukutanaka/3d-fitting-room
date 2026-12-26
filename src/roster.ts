// The roster: every person kept on this device, replacing the
// single-slot save (docs/PERSPECTIVES-2.md viewpoint R2-1:
// recognition is a property of a person who *reappears*, so the
// storage itself must hold more than one person and make calling
// one back cheap). Each entry is just a seed — the product's
// canonical, self-describing recipe — so an entry can never rot
// into an unreadable format: any seed version this app has ever
// written still decodes, and the person's name rides inside it.
//
// The roster lives in localStorage on this device only, like
// everything else here. The pre-roster single save
// (fitting-room.outfit.v1) is migrated, not discarded: the first
// load turns the saved person into the roster's first entry, and
// outfit.ts keeps writing that key for the current person, so
// the autosave behavior users already have is unchanged.

import { DEFAULT_OUTFIT, OUTFIT_STORAGE_KEY, sanitizeOutfit, type Outfit } from './outfit';
import { decodeSeed, encodeSeed } from './seed';
import { deviceStorage } from './storage';

export const ROSTER_STORAGE_KEY = 'fitting-room.roster.v1';

/** A device keeps at most this many people. Seeds are tiny; the
 *  cap exists so the list stays a list of people the user
 *  actually returns to, not an unbounded attic. */
export const MAX_ROSTER_ENTRIES = 50;

export interface RosterEntry {
  id: string;
  /** The person's seed (any decodable version; re-encoded to
   *  the current version whenever the entry is touched). */
  seed: string;
  updatedAt: number;
}

export interface Roster {
  entries: RosterEntry[];
  currentId: string;
}

let idCounter = 0;

/** A process-unique entry id. Ids are bookkeeping only — they
 *  never leave the device and carry no meaning. */
export function makeEntryId(): string {
  idCounter += 1;
  return `p${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.floor(
    Math.random() * 0x1000000,
  ).toString(36)}`;
}

export function makeEntry(seed: string, now: number = Date.now(), id: string = makeEntryId()): RosterEntry {
  return { id, seed, updatedAt: now };
}

/** Validate unknown data into a Roster. Entries whose seed no
 *  longer decodes are dropped (a roster entry that cannot call
 *  its person back is not an entry); duplicate ids collapse;
 *  the cap keeps the most recently updated entries; currentId
 *  must point at a surviving entry. Returns null when there is
 *  nothing usable at all, so the caller can migrate instead. */
export function sanitizeRoster(raw: unknown): Roster | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.entries)) return null;
  const seen = new Set<string>();
  const entries: RosterEntry[] = [];
  for (const item of o.entries) {
    if (typeof item !== 'object' || item === null) continue;
    const e = item as Record<string, unknown>;
    if (typeof e.id !== 'string' || !e.id || seen.has(e.id)) continue;
    if (typeof e.seed !== 'string' || !decodeSeed(e.seed)) continue;
    seen.add(e.id);
    entries.push({
      id: e.id,
      seed: e.seed,
      updatedAt: typeof e.updatedAt === 'number' && Number.isFinite(e.updatedAt) ? e.updatedAt : 0,
    });
  }
  if (!entries.length) return null;
  entries.sort((a, b) => a.updatedAt - b.updatedAt);
  const kept = entries.slice(-MAX_ROSTER_ENTRIES);
  const currentId =
    typeof o.currentId === 'string' && kept.some((e) => e.id === o.currentId)
      ? o.currentId
      : kept[kept.length - 1].id;
  return { entries: kept, currentId };
}

export type SaveStatus = 'saved' | 'blocked' | 'conflict' | 'partial';

export interface RosterDeletion {
  entry: RosterEntry;
  next: Roster;
  undo: (current: Roster) => Roster | null;
}

type RecoveryPlan =
  | { status: 'blocked' }
  | { status: 'full'; needed: number }
  | { status: 'ready'; additions: RosterEntry[]; next: Roster; commit: () => SaveStatus };

/** Never overwrite a list that we couldn't read or that changed in
 *  another tab while this tab had unsaved edits. */
export class RosterStore {
  private snapshot: string | null = null;
  private partialSnapshot = false;
  private legacy: string | null = null;
  status: SaveStatus = 'saved';

  constructor(private readonly storage: Storage = deviceStorage) {}

  load(): { roster: Roster; hadSavedPerson: boolean } {
    this.snapshot = this.legacy = null;
    this.partialSnapshot = false;
    this.status = 'saved';
    let initial = DEFAULT_OUTFIT;
    try {
      const raw = this.storage.getItem(ROSTER_STORAGE_KEY);
      if (raw !== null) {
        const data = JSON.parse(raw);
        const roster = sanitizeRoster(data);
        if (!roster) throw new Error('Unreadable roster');
        this.snapshot = raw;
        this.partialSnapshot = roster.entries.length !== data.entries.length;
        if (this.partialSnapshot) this.status = 'partial';
        return { roster, hadSavedPerson: true };
      }
      const legacy = this.storage.getItem(OUTFIT_STORAGE_KEY);
      if (legacy !== null) initial = sanitizeOutfit(JSON.parse(legacy));
      this.legacy = legacy;
    } catch {
      this.status = 'blocked';
    }
    const entry = makeEntry(encodeSeed(initial));
    const roster = { entries: [entry], currentId: entry.id };
    // Migrate a pre-roster save only when the roster really is absent.
    if (this.status === 'saved') this.save(roster);
    return { roster, hadSavedPerson: this.legacy !== null };
  }

  save(roster: Roster): SaveStatus {
    this.status = this.commit(roster);
    return this.status;
  }

  private commit(roster: Roster): SaveStatus {
    try {
      if (this.storage.getItem(ROSTER_STORAGE_KEY) !== this.snapshot ||
          (this.snapshot === null && this.storage.getItem(OUTFIT_STORAGE_KEY) !== this.legacy)) {
        return 'conflict';
      }
      // A retry or a temporary read failure must not turn a salvaged list into a full one.
      if (this.partialSnapshot) return 'partial';
      this.write(roster);
      return 'saved';
    } catch {
      return 'blocked';
    }
  }

  /** Unlike autosave, deletion and undo only reach the stage after a successful write.
   *  A failed attempt must not queue the deletion for the next autosave. */
  deletePerson(roster: Roster, id: string): RosterDeletion | null {
    const entry = roster.entries.find(item => item.id === id);
    if (!entry || this.status !== 'saved' || !this.snapshot) return null;
    // Do not delete from a stale view of the roster.
    const saved: (RosterEntry | null)[] = JSON.parse(this.snapshot).entries;
    if (saved.length !== roster.entries.length) return null;
    const seeds = new Map(roster.entries.map(item => [item.id, item.seed]));
    for (const item of saved) {
      if (!item || seeds.get(item.id) !== item.seed || !seeds.delete(item.id)) return null;
    }
    const next = removeEntry(roster, id);
    if (this.commit(next) !== 'saved') return null;
    const deleted = this.snapshot;
    return {
      entry, next,
      undo: current => {
        if (current !== next || this.snapshot !== deleted || this.status !== 'saved') return null;
        return this.commit(roster) === 'saved' ? roster : null;
      },
    };
  }

  private write(roster: Roster): void {
    const raw = JSON.stringify(roster);
    this.storage.setItem(ROSTER_STORAGE_KEY, raw);
    this.snapshot = raw;
    this.partialSnapshot = false;
    this.status = 'saved';
  }

  /** Keep the latest list intact. Copy the person on stage and unsaved
   *  edits, but never replay deletions or revive untouched background slots. */
  planRecovery(local: Roster): RecoveryPlan {
    const baseline = this.snapshot;
    try {
      const raw = this.storage.getItem(ROSTER_STORAGE_KEY);
      if (!raw || this.status !== 'conflict') return { status: 'blocked' };
      const data = JSON.parse(raw);
      const latest = sanitizeRoster(data);
      // Normal loading can salvage a partial list. Recovery must not write it back.
      if (!latest || latest.entries.length !== data.entries.length) return { status: 'blocked' };
      const previous = baseline ? sanitizeRoster(JSON.parse(baseline)) : null;
      const before = new Map(previous?.entries.map(e => [e.id, e.seed]));
      const saved = new Map(latest.entries.map(e => [e.id, e.seed]));
      const additions: RosterEntry[] = [];
      let currentId = local.currentId;
      for (const { id, seed } of local.entries) {
        if (saved.get(id) === seed || (id !== local.currentId && before.get(id) === seed)) continue;
        const copy = makeEntry(seed);
        if (id === local.currentId) currentId = copy.id;
        additions.push(copy);
      }
      const entries = [...latest.entries, ...additions];
      const needed = entries.length - MAX_ROSTER_ENTRIES;
      if (needed > 0) return { status: 'full', needed };
      const next = { entries, currentId };
      return {
        status: 'ready', additions, next,
        commit: () => {
          try {
            if (this.snapshot !== baseline || this.storage.getItem(ROSTER_STORAGE_KEY) !== raw) return 'conflict';
            this.write(next);
            return 'saved';
          } catch {
            // Keep the old snapshot and conflict warning until a confirmed save succeeds.
            return 'blocked';
          }
        },
      };
    } catch {
      return { status: 'blocked' };
    }
  }
}

export function currentEntry(roster: Roster): RosterEntry {
  return roster.entries.find((e) => e.id === roster.currentId) ?? roster.entries[roster.entries.length - 1];
}

/** The autosave path: the current person's latest seed replaces
 *  their entry's seed in place (same id, fresh timestamp). If
 *  the current id is somehow gone, the person is re-added. */
export function upsertCurrent(roster: Roster, seed: string, now: number = Date.now()): Roster {
  const at = roster.entries.findIndex((e) => e.id === roster.currentId);
  if (at < 0) {
    const entry = makeEntry(seed, now);
    return { entries: [...roster.entries, entry].slice(-MAX_ROSTER_ENTRIES), currentId: entry.id };
  }
  const entries = roster.entries.slice();
  entries[at] = { ...entries[at], seed, updatedAt: now };
  return { entries, currentId: roster.currentId };
}

/** A full roster is never permission to evict a saved person. */
export function addEntry(roster: Roster, seed: string, now: number = Date.now()): Roster | null {
  if (roster.entries.length >= MAX_ROSTER_ENTRIES) return null;
  const entry = makeEntry(seed, now);
  return { entries: [...roster.entries, entry], currentId: entry.id };
}

/** Reopening an identical snapshot should select it, not fill another
 *  slot. A different look or edit is a different snapshot, even when
 *  the name matches. Compare older seed versions in today's format. */
export function restoreEntry(roster: Roster, person: Outfit): Roster | null {
  const seed = encodeSeed(person);
  const matches = (entry: RosterEntry): boolean => {
    if (entry.seed === seed) return true;
    const saved = decodeSeed(entry.seed);
    return saved !== null && encodeSeed(saved) === seed;
  };
  if (matches(currentEntry(roster))) return roster;
  const existing = roster.entries.find(matches);
  return existing ? { ...roster, currentId: existing.id } : addEntry(roster, seed);
}

/** Remove a person. Removing the current person moves current
 *  to the most recently updated remaining person; removing the
 *  last person leaves a fresh default person, because the app
 *  always has someone on stage. */
export function removeEntry(roster: Roster, id: string): Roster {
  const entries = roster.entries.filter((e) => e.id !== id);
  if (!entries.length) {
    const entry = makeEntry(encodeSeed(DEFAULT_OUTFIT));
    return { entries: [entry], currentId: entry.id };
  }
  const currentId =
    roster.currentId === id
      ? entries.reduce((a, b) => (a.updatedAt >= b.updatedAt ? a : b)).id
      : roster.currentId;
  return { entries, currentId };
}

/** Rename a person in place: decode their seed, set the name,
 *  re-encode. The name lives in the seed, so renaming is just
 *  re-issuing the person's recipe with the name field changed —
 *  there is no separate name table to drift out of sync. */
export function renameEntry(roster: Roster, id: string, name: string, now: number = Date.now()): Roster | null {
  const at = roster.entries.findIndex((e) => e.id === id);
  if (at < 0) return null;
  const outfit = decodeSeed(roster.entries[at].seed);
  if (!outfit) return null;
  const entries = roster.entries.slice();
  entries[at] = { ...entries[at], seed: encodeSeed({ ...outfit, name }), updatedAt: now };
  return { entries, currentId: roster.currentId };
}
