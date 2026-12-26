import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Scene, Vector3, WebGLRenderTarget, type PerspectiveCamera, type WebGLRenderer } from 'three';
import { HEIGHT_MAX, HEIGHT_MIN } from '../src/character';
import { PhotoPreview, VrPhoto } from '../src/photo';
import { MIRROR_FRAME_LAYER } from '../src/scene';
import { NO_MIRROR_LAYER } from '../src/vr';

describe('VR photo frame', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(enabled: boolean) {
    const previous = new WebGLRenderTarget();
    const renderer = {
      xr: { enabled },
      getRenderTarget: () => previous,
      getActiveCubeFace: () => 2,
      getActiveMipmapLevel: () => 1,
      setRenderTarget: vi.fn(),
      render: vi.fn((_scene: Scene, _camera: PerspectiveCamera) => {}),
      readRenderTargetPixels: vi.fn((_target, _x, _y, width, height, pixels) => {
        pixels[0] = 12;
        pixels[(height - 1) * width * 4] = 34;
      }),
    };
    const ctx = {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: vi.fn(),
    };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    const photo = new VrPhoto();
    const capture = (height = 1.7) => photo.capture(renderer as unknown as WebGLRenderer, new Scene(), height);
    return { renderer, previous, ctx, capture };
  }

  it.each([HEIGHT_MIN, HEIGHT_MAX])('keeps hats and shoes inside the square at %s m without VR overlays', height => {
    const { renderer, previous, ctx, capture } = setup(true);
    renderer.render.mockImplementation((_scene, camera) => {
      expect(renderer.xr.enabled).toBe(false);
      expect(camera.layers.isEnabled(NO_MIRROR_LAYER)).toBe(false);
      expect(camera.layers.isEnabled(MIRROR_FRAME_LAYER)).toBe(true);
      expect(camera.aspect).toBe(1);
      for (const y of [0, height + 0.12]) {
        expect(Math.abs(new Vector3(0, y, 0.2).project(camera).y)).toBeLessThan(1);
      }
    });
    const canvas = capture(height);
    expect(renderer.render).toHaveBeenCalledOnce();
    const target = renderer.setRenderTarget.mock.calls[0][0];
    expect(target.isXRRenderTarget).toBe(true);
    expect(target.texture.internalFormat).toBe('RGBA8');
    expect(target.texture.colorSpace).toBe('srgb');
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previous, 2, 1);
    expect(renderer.xr.enabled).toBe(true);
    expect(canvas.width).toBe(canvas.height);
    const image = ctx.putImageData.mock.calls[0][0];
    expect(image.data[0]).toBe(34);
    expect(image.data[(canvas.height - 1) * canvas.width * 4]).toBe(12);
  });

  it('rejects silent readback failures instead of replacing a photo with a blank card', () => {
    const { renderer, capture } = setup(true);
    renderer.readRenderTargetPixels.mockImplementationOnce(() => {});
    expect(() => capture()).toThrow('Empty VR photo');
    expect(renderer.xr.enabled).toBe(true);
    expect(capture().width).toBeGreaterThan(0);
  });

  it.each(['render', 'readRenderTargetPixels'] as const)('restores XR and the previous target when %s fails', method => {
    for (const enabled of [false, true]) {
      const { renderer, previous, capture } = setup(enabled);
      renderer[method].mockImplementationOnce(() => { throw new Error('capture failed'); });
      expect(() => capture()).toThrow('capture failed');
      expect(renderer.xr.enabled).toBe(enabled);
      expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previous, 2, 1);
      expect(capture().width).toBeGreaterThan(0);
    }
  });
});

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
