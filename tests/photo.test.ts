import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PhotoPreview } from '../src/photo';

describe('latest photo', () => {
  const decode = vi.fn<() => Promise<void>>();
  const render = async () => ({ blob: new Blob(['photo']), description: 'Dress' });

  beforeEach(() => {
    decode.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('Image', class { decode = decode; });
    vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValue('blob:next');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses the original bytes and releases the old photo only after replacement', async () => {
    const preview = new PhotoPreview();
    const original = await render();
    expect(await preview.capture(async () => original)).toEqual({ url: 'blob:first', description: 'Dress' });
    expect(URL.createObjectURL).toHaveBeenCalledWith(original.blob);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    const next = preview.capture(render);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    expect((await next)?.url).toBe('blob:next');
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:first');
  });

  it('ignores a double tap and accepts another photo after an encoding error', async () => {
    const preview = new PhotoPreview();
    const duplicate = vi.fn(render);
    const pending = preview.capture(async () => { throw new Error('encode'); });
    expect(preview.capture(duplicate)).toBeUndefined();
    expect(duplicate).not.toHaveBeenCalled();
    await expect(pending).rejects.toThrow('encode');
    expect((await preview.capture(render))?.url).toBe('blob:first');
  });

  it('keeps the last good preview when decoding fails and allows retry', async () => {
    const preview = new PhotoPreview();
    await preview.capture(render);
    decode.mockRejectedValueOnce(new Error('decode'));
    await expect(preview.capture(render)).rejects.toThrow('decode');
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:next');
    await preview.capture(render);
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:first');
  });
});
