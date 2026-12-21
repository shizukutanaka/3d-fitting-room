import { selectedAdditions } from './backupSelection';
import { DEFAULT_OUTFIT } from './outfit';
import { MAX_ROSTER_ENTRIES, currentEntry, makeEntry, type Roster, type RosterEntry } from './roster';
import { decodeSeed, encodeSeed } from './seed';

const FORMAT = 'fitting-room.people.v1';
export const MAX_BACKUP_BYTES = 32 * 1024;

/** Only export person recipes. The first is the active person; local
 *  IDs, timestamps, history and connection settings stay on this device. */
export function exportPeople(roster: Roster): string {
  const current = currentEntry(roster);
  const seeds = [current.seed, ...roster.entries.filter(e => e !== current).map(e => e.seed)];
  return JSON.stringify({ format: FORMAT, seeds });
}

type RestorePlan =
  | { status: 'invalid' | 'unchanged' | 'full' }
  | {
      status: 'ready';
      additions: RosterEntry[];
      capacity: number;
      replacesStarter: boolean;
      apply: (selected?: ReadonlySet<number>) => Roster | null;
    };

/** Plan a whole import before changing anything. Match each existing slot
 *  at most once: two intentionally identical people survive a round trip,
 *  but importing the same backup twice never creates extra copies. */
export function planRestore(roster: Roster, text: string): RestorePlan {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { status: 'invalid' };
  }
  if (data?.format !== FORMAT || !Array.isArray(data.seeds) ||
      !data.seeds.length || data.seeds.length > MAX_ROSTER_ENTRIES) {
    return { status: 'invalid' };
  }

  const unmatched = roster.entries.map(entry => ({
    entry, seed: encodeSeed(decodeSeed(entry.seed)!),
  }));
  const starter = unmatched.length === 1 && unmatched[0].seed === encodeSeed(DEFAULT_OUTFIT);
  const additions: RosterEntry[] = [];
  let first: RosterEntry | undefined;
  for (const raw of data.seeds) {
    const person = decodeSeed(raw);
    if (!person) return { status: 'invalid' };
    const seed = encodeSeed(person);
    const index = unmatched.findIndex(e => e.seed === seed);
    if (index >= 0) {
      const [match] = unmatched.splice(index, 1);
      first ??= match.entry;
    } else {
      const entry = makeEntry(seed);
      additions.push(entry);
      first ??= entry;
    }
  }
  if (!additions.length) return { status: 'unchanged' };

  // A new device already has one default mannequin. Allow restoring all
  // 50 people there, with explicit confirmation of the replacement.
  const replacesStarter = starter && unmatched.length === 1;
  const kept = replacesStarter ? [] : roster.entries;
  const capacity = MAX_ROSTER_ENTRIES - kept.length;
  if (capacity <= 0) return { status: 'full' };
  return {
    status: 'ready', additions, capacity, replacesStarter,
    apply(selected) {
      const chosen = selectedAdditions(additions, capacity, selected);
      if (!chosen) return null;
      // Never activate an unchecked person on a fresh device.
      const currentId = starter && first?.id !== roster.currentId ? chosen[0].id : roster.currentId;
      return { entries: [...kept, ...chosen], currentId };
    },
  };
}
