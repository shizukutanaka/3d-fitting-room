import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OUTFIT } from '../src/outfit';
import { decodeSeed, encodeSeed } from '../src/seed';
import { buildShareUrl, copyShareText, seedFromInput, seedFromShareUrl } from '../src/sharelink';

describe('share links', () => {
  it('carries the seed in the URL fragment and replaces an old one', () => {
    const first = buildShareUrl('https://example.com/app/?x=1#old', 'FR1-abc');
    expect(first).toBe('https://example.com/app/?x=1#seed=FR1-abc');
    expect(seedFromShareUrl(first)).toBe('FR1-abc');
    expect(seedFromShareUrl(buildShareUrl(first, 'FR1-next'))).toBe('FR1-next');
  });

  it('escapes the seed and rejects unrelated hashes', () => {
    const url = buildShareUrl('https://example.com/', 'a+b c');
    expect(url).toContain('a%2Bb%20c');
    expect(seedFromShareUrl(url)).toBe('a+b c');
    expect(seedFromShareUrl('https://example.com/#other')).toBeNull();
  });

  it.each(['%', 'FR6-abc%2', '%E3%81', '%FF'])('ignores an invalid fragment without blocking launch: %s', (seed) => {
    expect(seedFromShareUrl('https://example.com/#seed=' + seed)).toBeNull();
  });
});

describe('pasting a seed or a shared link', () => {
  const seed = encodeSeed({ ...DEFAULT_OUTFIT, name: '空', topStyle: 'hoodie' });

  it('restores the same named person and outfit from text or a link', () => {
    const url = buildShareUrl('https://example.com/room/?diag', seed);
    for (const input of [seed, url, url.replace('https:', 'http:')]) {
      const person = decodeSeed(seedFromInput('  ' + input + '\n'));
      expect(person?.name).toBe('空');
      expect(encodeSeed(person!)).toBe(seed);
    }
  });

  it('preserves support for old raw seeds', () => {
    const old = 'FR1-' + Buffer.from([1, 204, 26, 6, 4, 2, 1, 2, 1, 1, 1, 1]).toString('base64url');
    expect(decodeSeed(seedFromInput(old))).not.toBeNull();
  });

  it.each(['', 'https://example.com/?seed=' + seed, 'https://example.com/#seed=%',
    'https://example.com/#seed=broken', 'javascript:void(0)#seed=' + seed,
  ])('does not import an invalid link or seed: %s', input => {
    expect(decodeSeed(seedFromInput(input))).toBeNull();
  });
});

describe('copying share text', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reports success only after the clipboard accepts the exact text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const url = buildShareUrl('https://example.com/', 'FR6-abc');
    await expect(copyShareText(url)).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith(url);
  });

  it('falls back for missing, blocked and rejected clipboard access', async () => {
    for (const browser of [
      {},
      { get clipboard() { throw new Error('blocked'); } },
      { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } },
    ]) {
      vi.stubGlobal('navigator', browser);
      await expect(copyShareText('FR6-abc')).resolves.toBe(false);
    }
  });
});
