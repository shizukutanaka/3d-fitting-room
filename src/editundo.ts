// Session-local undo/redo for person + outfit edits. Stores only compact
// seed strings: no extra device persistence, no asset or network cost.

import type { Look } from './looks';
import type { Roster } from './roster';

export class EditHistory {
  private undoStack: string[] = [];
  private redoStack: string[] = [];

  constructor(private readonly limit = 100) {}

  record(before: string, after: string): void {
    if (before === after) return;
    this.undoStack.push(before);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(current: string): string | null {
    const target = this.undoStack.pop() ?? null;
    if (target === null || target === current) return null;
    this.redoStack.push(current);
    return target;
  }

  redo(current: string): string | null {
    const target = this.redoStack.pop() ?? null;
    if (target === null || target === current) return null;
    this.undoStack.push(current);
    return target;
  }
}

interface PersonEdits {
  history: EditHistory;
  prevLook: Look | null;
}

/** Navigation selects an editing session by stable roster ID. Names and
 *  seeds can change or be identical for two different people. */
export class RosterEdits {
  private readonly sessions = new Map<string, PersonEdits>();

  forPerson(id: string): PersonEdits {
    let session = this.sessions.get(id);
    if (!session) {
      session = { history: new EditHistory(), prevLook: null };
      this.sessions.set(id, session);
    }
    return session;
  }

  select(roster: Roster): PersonEdits {
    // A full roster can retire an entry when a new person is created.
    const remaining = new Set(roster.entries.map((entry) => entry.id));
    for (const id of this.sessions.keys()) {
      if (!remaining.has(id)) this.sessions.delete(id);
    }
    return this.forPerson(roster.currentId);
  }
}
