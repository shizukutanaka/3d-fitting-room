import { describe, expect, it } from 'vitest';
import {
  FittingRoomSound,
  SOUND_RECIPES,
  SOUND_STORAGE_KEY,
  loadSoundEnabled,
  saveSoundEnabled,
} from '../src/sound';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe('procedural UI sound recipes (WORLD-CLASS S3)', () => {
  it('keeps feedback short, quiet, and synthesized from oscillator frequencies', () => {
    for (const recipe of Object.values(SOUND_RECIPES)) {
      expect(recipe.durationSec).toBeLessThanOrEqual(0.2);
      expect(recipe.gain).toBeLessThanOrEqual(0.1);
      expect(recipe.frequencies.length).toBeGreaterThan(0);
      for (const frequency of recipe.frequencies) {
        expect(frequency).toBeGreaterThan(100);
        expect(frequency).toBeLessThan(4000);
      }
    }
    expect(SOUND_RECIPES.change.durationSec).toBeGreaterThan(SOUND_RECIPES.tap.durationSec);
  });

  it('defaults sound on, persists mute, and survives unavailable storage', () => {
    expect(loadSoundEnabled(null)).toBe(true);
    const storage = memoryStorage();
    expect(loadSoundEnabled(storage)).toBe(true);
    saveSoundEnabled(false, storage);
    expect(storage.data.get(SOUND_STORAGE_KEY)).toBe('off');
    expect(loadSoundEnabled(storage)).toBe(false);
    saveSoundEnabled(true, storage);
    expect(loadSoundEnabled(storage)).toBe(true);
  });

  it('toggle persists the mute state even where WebAudio cannot start', () => {
    const storage = memoryStorage();
    const sound = new FittingRoomSound(storage);
    expect(sound.isEnabled()).toBe(true);
    expect(sound.toggle()).toBe(false);
    expect(storage.data.get(SOUND_STORAGE_KEY)).toBe('off');
    expect(new FittingRoomSound(storage).isEnabled()).toBe(false);
    sound.setEnabled(true);
    expect(storage.data.get(SOUND_STORAGE_KEY)).toBe('on');
  });
});
