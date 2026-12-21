import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelDownload } from '../src/modelDownload';

const build = async () => ({
  bytes: new Uint8Array([99, 1, 2, 3, 99]).subarray(1, 4), parts: 1, seed: 'first',
});

describe('3D download recovery', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses just the exported bytes and swaps the URL and metadata together', async () => {
    const download = new ModelDownload();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    expect(await download.prepare('glb', build)).toBe(true);
    const first = download.latest!;
    expect(first.filename).toBe('fitting-room-character.glb');
    const blob = await (await fetch(first.url)).blob();
    expect(blob.type).toBe('model/gltf-binary');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(revoke).not.toHaveBeenCalled();
    await download.prepare('vrm', async () => ({ ...await build(), seed: 'second' }));
    expect(download.latest).toMatchObject({ filename: 'fitting-room-character.vrm', seed: 'second' });
    expect(revoke).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith(first.url);
    URL.revokeObjectURL(download.latest!.url);
  });

  it('retains the last file through generation and allocation failures and accepts a retry', async () => {
    const download = new ModelDownload();
    await download.prepare('vrm', build);
    const first = download.latest;
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    expect(await download.prepare('glb', async () => { throw new Error('offline'); })).toBe(false);
    expect(await download.prepare('glb', async () => ({ ...await build(), bytes: new Uint8Array() }))).toBe(false);
    vi.spyOn(URL, 'createObjectURL').mockImplementationOnce(() => { throw new Error('allocation'); });
    expect(await download.prepare('glb', build)).toBe(false);
    expect(download.status).toBe('failed');
    expect(download.latest).toBe(first);
    expect(revoke).not.toHaveBeenCalled();
    expect(await download.prepare('glb', build)).toBe(true);
    expect(download.status).toBe('ready');
    URL.revokeObjectURL(download.latest!.url);
  });

  it('ignores double taps and late completion after a timeout', async () => {
    vi.useFakeTimers();
    const download = new ModelDownload();
    const previous = await build();
    let finish!: (file: typeof previous) => void;
    const pending = download.prepare('glb', () => new Promise(resolve => { finish = resolve; }));
    const duplicate = vi.fn(build);
    expect(await download.prepare('vrm', duplicate)).toBe(false);
    expect(duplicate).not.toHaveBeenCalled();
    expect(download.status).toBe('building');
    await vi.advanceTimersByTimeAsync(30000);
    expect(await pending).toBe(false);
    expect(download.status).toBe('failed');
    await download.prepare('vrm', build);
    finish(previous);
    await Promise.resolve();
    expect(download.latest?.format).toBe('vrm');
    expect(vi.getTimerCount()).toBe(0);
    URL.revokeObjectURL(download.latest!.url);
  });
});
