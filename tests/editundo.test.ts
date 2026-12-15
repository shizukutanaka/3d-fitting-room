import { describe, expect, it } from 'vitest';
import { EditHistory, RosterEdits } from '../src/editundo';
import { makeEntry } from '../src/roster';
import { lookOf } from '../src/looks';
import { DEFAULT_OUTFIT } from '../src/outfit';
import { encodeSeed } from '../src/seed';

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

describe('RosterEdits', () => {
  const seed = encodeSeed(DEFAULT_OUTFIT);
  const entries = [makeEntry(seed, 1, 'a'), makeEntry(seed, 2, 'b')];

  it('keeps undo, redo and previous clothes separate even for identical people', () => {
    const edits = new RosterEdits();
    const a = edits.select({ entries, currentId: 'a' });
    const dress = { ...DEFAULT_OUTFIT, topStyle: 'dress' as const };
    a.history.record(encodeSeed(dress), seed);
    a.prevLook = lookOf(dress);

    const b = edits.select({ entries, currentId: 'b' });
    expect(b.history.undo(seed)).toBeNull();
    expect(b.prevLook).toBeNull();
    b.history.record(seed, 'renamed');
    expect(b.history.undo('renamed')).toBe(seed);

    const back = edits.select({ entries, currentId: 'a' });
    expect(back.prevLook).toEqual(lookOf(dress));
    expect(back.history.undo(seed)).toBe(encodeSeed(dress));
    expect(edits.select({ entries, currentId: 'b' }).history.redo(seed)).toBe('renamed');
  });

  it('discards history for removed or retired entries only', () => {
    const edits = new RosterEdits();
    edits.forPerson('a').history.record('before-a', seed);
    edits.forPerson('b').history.record('before-b', seed);
    const kept = edits.select({ entries: [entries[1]], currentId: 'b' });
    expect(kept.history.undo(seed)).toBe('before-b');
    expect(edits.select({ entries, currentId: 'a' }).history.canUndo()).toBe(false);
  });
});
