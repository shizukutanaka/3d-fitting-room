import { PerspectiveCamera, SRGBColorSpace, WebGLRenderTarget, type Scene, type WebGLRenderer } from 'three';
import { MIRROR_FRAME_LAYER } from './scene';

const PHOTO_SIDE = 800;

// Three r170 applies display tone mapping only to the screen and XR output targets.
class PhotoTarget extends WebGLRenderTarget {
  readonly isXRRenderTarget = true;
}

/** Render the card's square directly, omitting the panel, rays and diagnostics. */
export class VrPhoto {
  private camera = new PerspectiveCamera(40, 1, 0.1, 60);
  private target = new PhotoTarget(PHOTO_SIDE, PHOTO_SIDE, {
    colorSpace: SRGBColorSpace,
    internalFormat: 'RGBA8', // Output shaders already encode sRGB; avoid a second conversion on write.
  });

  constructor() {
    this.camera.layers.enable(MIRROR_FRAME_LAYER);
  }

  capture(renderer: WebGLRenderer, scene: Scene, height: number): HTMLCanvasElement {
    this.camera.position.set(0, height * 0.76, 3.9);
    this.camera.lookAt(0, height * 0.54, 0);
    this.camera.updateMatrixWorld();
    const stride = PHOTO_SIDE * 4;
    const pixels = new Uint8Array(stride * PHOTO_SIDE);
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const level = renderer.getActiveMipmapLevel();
    const xrEnabled = renderer.xr.enabled;
    // Never yield to the next headset frame with the photo target bound.
    try {
      renderer.xr.enabled = false;
      renderer.setRenderTarget(this.target);
      renderer.render(scene, this.camera);
      renderer.readRenderTargetPixels(this.target, 0, 0, PHOTO_SIDE, PHOTO_SIDE, pixels);
    } finally {
      renderer.xr.enabled = xrEnabled;
      renderer.setRenderTarget(previous, face, level);
    }

    // WebGL can fail without throwing. The room's opaque background cannot be all zeroes.
    if (!pixels.some(Boolean)) throw new Error('Empty VR photo');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = PHOTO_SIDE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    const image = ctx.createImageData(PHOTO_SIDE, PHOTO_SIDE);
    for (let y = 0; y < PHOTO_SIDE; y++) {
      const start = (PHOTO_SIDE - y - 1) * stride;
      image.data.set(pixels.subarray(start, start + stride), y * stride);
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }
}

type RenderPhoto = () => Promise<{ blob: Blob; description: string }>;

/** Hold only the latest photo, in memory. Keep the previous one available
 *  if the browser cannot encode or decode its replacement. */
export class PhotoPreview {
  private url?: string;
  private busy = false;

  capture(render: RenderPhoto): Promise<{ url: string; description: string }> | undefined {
    if (this.busy) return;
    this.busy = true;
    return this.replace(render).finally(() => { this.busy = false; });
  }

  private async replace(render: RenderPhoto) {
    const { blob, description } = await render();
    const next = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = next;
      await image.decode();
    } catch (error) {
      URL.revokeObjectURL(next);
      throw error;
    }
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = next;
    return { url: next, description };
  }
}
