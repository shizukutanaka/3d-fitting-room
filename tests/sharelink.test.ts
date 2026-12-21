import { describe, expect, it } from 'vitest';
import { buildShareUrl, seedFromShareUrl } from '../src/sharelink';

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
