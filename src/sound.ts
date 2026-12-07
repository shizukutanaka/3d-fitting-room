// Procedural UI sound (WORLD-CLASS.md S3). No audio assets ship: the
// click, cloth-change confirmation, photo shutter, and quiet room tone
// are synthesized with WebAudio on the device. The context is created
// only inside a user gesture, satisfying browser autoplay rules.

export const SOUND_STORAGE_KEY = 'fitting-room.sound.v1';

export interface SoundRecipe {
  readonly durationSec: number;
  readonly gain: number;
  readonly frequencies: readonly number[];
}

/** Small, quiet envelopes. The values are fixed so tests can pin the
 *  sound design without needing an audio device. */
export const SOUND_RECIPES = {
  tap: { durationSec: 0.045, gain: 0.055, frequencies: [980, 1470] },
  change: { durationSec: 0.16, gain: 0.075, frequencies: [392, 523.25, 659.25] },
  photo: { durationSec: 0.11, gain: 0.085, frequencies: [1560, 1040] },
} as const satisfies Record<string, SoundRecipe>;

export type UiSoundKind = keyof typeof SOUND_RECIPES;

export function loadSoundEnabled(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return storage?.getItem(SOUND_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveSoundEnabled(enabled: boolean, storage: Pick<Storage, 'setItem'> | null): void {
  try {
    storage?.setItem(SOUND_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Sound preference is convenience only.
  }
}

interface AudioContextLike {
  currentTime: number;
  destination: AudioDestinationNode;
  state: AudioContextState;
  resume(): Promise<void>;
  createGain(): GainNode;
  createOscillator(): OscillatorNode;
  createBiquadFilter(): BiquadFilterNode;
  createBufferSource(): AudioBufferSourceNode;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  sampleRate: number;
}

export class FittingRoomSound {
  private ctx: AudioContextLike | null = null;
  private master: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private ambientStarted = false;
  private noiseBuffer: AudioBuffer | null = null;
  private enabled: boolean;

  constructor(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage) {
    this.enabled = loadSoundEnabled(storage);
    this.storage = storage;
  }

  private readonly storage: Pick<Storage, 'setItem'> | null;

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Whether WebAudio has been unlocked by a user gesture. */
  isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state !== 'suspended';
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    saveSoundEnabled(enabled, this.storage);
    if (this.master) this.master.gain.value = enabled ? 0.85 : 0;
    if (enabled) this.startAmbient();
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled);
    if (this.enabled) this.play('tap');
    return this.enabled;
  }

  /** Create/resume the context. Must be called from a user gesture;
   *  failures are deliberately silent because sound is enhancement,
   *  never a requirement for using the fitting room. */
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      try {
        this.ctx = new Ctor() as AudioContextLike;
        this.master = this.ctx.createGain();
        this.master.gain.value = this.enabled ? 0.85 : 0;
        this.master.connect(this.ctx.destination);
      } catch {
        this.ctx = null;
        this.master = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    this.startAmbient();
  }

  play(kind: UiSoundKind): void {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.master) return;
    const recipe = SOUND_RECIPES[kind];
    const now = this.ctx.currentTime;
    recipe.frequencies.forEach((frequency, index) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = kind === 'change' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(frequency, now);
      if (kind === 'photo') osc.frequency.exponentialRampToValueAtTime(frequency * 0.72, now + recipe.durationSec);
      const offset = kind === 'change' ? index * 0.028 : index * 0.012;
      const start = now + offset;
      const end = start + recipe.durationSec;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(recipe.gain / recipe.frequencies.length, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(this.master!);
      osc.start(start);
      osc.stop(end + 0.01);
    });
    if (kind === 'change' || kind === 'photo') this.playNoiseBurst(kind === 'change' ? 0.13 : 0.035, kind === 'change' ? 900 : 2600, kind === 'change' ? 0.035 : 0.06);
  }

  private playNoiseBurst(durationSec: number, frequency: number, gainValue: number): void {
    if (!this.ctx || !this.master) return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.getNoiseBuffer();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = 0.8;
    const gain = this.ctx.createGain();
    const now = this.ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainValue, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start(now, Math.random() * 0.5);
    source.stop(now + durationSec + 0.01);
  }

  private getNoiseBuffer(): AudioBuffer {
    if (!this.ctx) throw new Error('audio context unavailable');
    if (!this.noiseBuffer) {
      const length = this.ctx.sampleRate * 2;
      const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      // Filtered pseudo-random noise; deterministic enough in use because
      // only its broad spectrum is audible, not its exact sequence.
      let seed = 0x2f6e2b1;
      for (let i = 0; i < length; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        data[i] = (seed / 0xffffffff) * 2 - 1;
      }
      this.noiseBuffer = buffer;
    }
    return this.noiseBuffer;
  }

  /** The room tone is extremely quiet, looped filtered noise. It starts
   *  only after the first user gesture and is silenced by the same mute. */
  private startAmbient(): void {
    if (!this.enabled || this.ambientStarted || !this.ctx || !this.master) return;
    try {
      const source = this.ctx.createBufferSource();
      source.buffer = this.getNoiseBuffer();
      source.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 360;
      filter.Q.value = 0.35;
      this.ambientGain = this.ctx.createGain();
      this.ambientGain.gain.value = 0.006;
      source.connect(filter);
      filter.connect(this.ambientGain);
      this.ambientGain.connect(this.master);
      source.start();
      this.ambientStarted = true;
    } catch {
      // Ambience is optional.
    }
  }
}
