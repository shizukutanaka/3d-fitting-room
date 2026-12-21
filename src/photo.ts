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
