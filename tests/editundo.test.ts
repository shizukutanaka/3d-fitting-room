import { describe, expect, it } from 'vitest';
import { EditHistory } from '../src/editundo';

describe('EditHistory', () => {
  it('records committed edits and walks backward and forward', () => {
    const h = new EditHistory();
    h.record('a', 'b');
    h.record('b', 'c');
    expect(h.canUndo()).toBe(true);
    expect(h.undo('c')).toBe('b');
    expect(h.canRedo()).toBe(true);
    expect(h.redo('b')).toBe('c');
  });

  it('ignores no-op edits and clears redo on a new edit', () => {
    const h = new EditHistory();
    h.record('a', 'a');
    expect(h.canUndo()).toBe(false);
    h.record('a', 'b');
    h.undo('b');
    h.record('a', 'c');
    expect(h.canRedo()).toBe(false);
    expect(h.undo('c')).toBe('a');
  });

  it('caps the undo stack', () => {
    const h = new EditHistory(2);
    h.record('a', 'b');
    h.record('b', 'c');
    h.record('c', 'd');
    expect(h.undo('d')).toBe('c');
    expect(h.undo('c')).toBe('b');
    expect(h.canUndo()).toBe(false);
  });
});
