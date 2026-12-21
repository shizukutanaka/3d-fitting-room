import { afterEach, describe, expect, it, vi } from 'vitest';
import { VIDEO_MIME_CANDIDATES, keepVideo, pickVideoMimeType, recordVideo, videoExtension } from '../src/videoexport';

describe('video export MIME selection', () => {
  it('prefers mp4 when the browser supports it', () => {
    expect(pickVideoMimeType((m) => m === 'video/mp4;codecs=avc1.42E01E')).toBe('video/mp4;codecs=avc1.42E01E');
  });

  it('falls back through webm codecs in order', () => {
    expect(pickVideoMimeType((m) => m === 'video/webm;codecs=vp8' || m === 'video/webm')).toBe('video/webm;codecs=vp8');
    expect(pickVideoMimeType((m) => m === 'video/webm')).toBe('video/webm');
  });

  it('returns null when recording is unsupported', () => {
    expect(pickVideoMimeType(() => false)).toBeNull();
  });

  it('keeps the candidate order stable', () => {
    expect(VIDEO_MIME_CANDIDATES[0]).toBe('video/mp4;codecs=avc1.42E01E');
    expect(VIDEO_MIME_CANDIDATES.at(-1)).toBe('video/mp4');
  });

  it('maps MIME families to file extensions', () => {
    expect(videoExtension('video/mp4')).toBe('mp4');
    expect(videoExtension('video/webm;codecs=vp9')).toBe('webm');
  });
});

describe('latest recording', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('retains the original bytes and releases only the superseded take', async () => {
    const link = { href: '', download: '' };
    const mp4 = new Blob(['first take'], { type: 'video/mp4;codecs=h264' });
    const webm = new Blob(['second take'], { type: 'video/webm;codecs=vp8' });
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    keepVideo(link, mp4);
    const first = link.href;
    expect(link.download).toBe('3d-fitting-room.mp4');
    expect(await (await fetch(first)).text()).toBe('first take');
    expect(revoke).not.toHaveBeenCalled();
    keepVideo(link, webm);
    expect(revoke).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith(first);
    expect(link.download).toBe('3d-fitting-room.webm');
    expect(await (await fetch(link.href)).text()).toBe('second take');
    URL.revokeObjectURL(link.href);
  });

  it('preserves the last download when a new URL cannot be allocated', () => {
    const link = { href: 'blob:previous', download: '3d-fitting-room.mp4' };
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { throw new Error('allocation failed'); });
    expect(() => keepVideo(link, new Blob(['next take']))).toThrow('allocation failed');
    expect(link.href).toBe('blob:previous');
    expect(link.download).toBe('3d-fitting-room.mp4');
    expect(revoke).not.toHaveBeenCalled();
  });
});

describe('motion recording', () => {
  function setup() {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    const controller = new AbortController();
    const track = { stop: vi.fn() };
    const canvas = { captureStream: () => ({ getTracks: () => [track] }) } as unknown as HTMLCanvasElement;
    class Recorder {
      state = 'inactive';
      ondataavailable!: (event: { data: Blob }) => void;
      onstop!: () => void;
      onerror!: () => void;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable({ data: new Blob(['last frame']) });
        this.onstop();
      }
    }
    const media = new Recorder();
    vi.stubGlobal('MediaRecorder', vi.fn(() => media));
    const start = (draw = () => true) => recordVideo(canvas, 'video/mp4', controller.signal, draw);
    return { media, start, track, controller };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('includes the final encoded chunk only when the entire take finishes', async () => {
    const { media, start, track } = setup();
    const result = start();
    media.ondataavailable({ data: new Blob(['first, ']) });
    vi.advanceTimersByTime(4200);
    const clip = await result;
    expect(clip?.type).toBe('video/mp4');
    expect(await clip?.text()).toBe('first, last frame');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('discards even buffered frames when the depicted person changes mid-take', async () => {
    const { media, start, track } = setup();
    let unchanged = true;
    const result = start(() => unchanged);
    media.ondataavailable({ data: new Blob(['before change']) });
    unchanged = false;
    vi.advanceTimersByTime(16);
    await expect(result).resolves.toBeNull();
    expect(media.state).toBe('inactive');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels immediately even if the browser suspends animation frames', async () => {
    const { start, track, controller } = setup();
    const result = start();
    controller.abort();
    await expect(result).resolves.toBeNull();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not accept a recorder that stops early', async () => {
    const { start, media } = setup();
    const result = start();
    media.stop();
    await expect(result).resolves.toBeNull();
  });

  it('releases the stream if the codec fails to initialize or encode', async () => {
    const { media, start, track } = setup();
    const result = start();
    media.onerror();
    await expect(result).rejects.toThrow('Video recorder failed');
    vi.stubGlobal('MediaRecorder', vi.fn(() => { throw new Error('codec'); }));
    await expect(start()).rejects.toThrow('codec');
    expect(track.stop).toHaveBeenCalledTimes(2);
  });

  it('does not leave the modal waiting forever for an encoder to finish', async () => {
    const { media, start, track } = setup();
    media.stop = () => { media.state = 'inactive'; };
    const result = start();
    vi.advanceTimersByTime(14200);
    await expect(result).rejects.toThrow('timed out');
    expect(track.stop).toHaveBeenCalledOnce();
  });
});
