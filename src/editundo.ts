// Session-local undo/redo for person + outfit edits. Stores only compact
// seed strings: no extra device persistence, no asset or network cost.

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
