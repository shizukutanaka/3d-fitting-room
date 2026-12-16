import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const config = JSON.parse(readFileSync(new URL('../tools/deform-harness/config.json', import.meta.url), 'utf8'));

describe('deform harness thresholds (frozen before measurement)', () => {
  it('frame time p95 <= 1.1 ms', () => {
    expect(config.thresholds.frameTimeMs.p95Max).toBe(1.1);
  });
  it('unseen-pose error median <= 2 mm, p95 <= 5 mm, max <= 10 mm', () => {
    expect(config.thresholds.unseenPoseErrorMm).toMatchObject({ medianMax: 2, p95Max: 5, maxMax: 10 });
  });
  it('segment 7 is always a validation segment and splits are per segment', () => {
    expect(config.split.unit).toBe('segment');
    expect(config.split.validationSegmentsFixed).toContain(7);
  });
});
