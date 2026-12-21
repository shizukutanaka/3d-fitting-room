import type { ExportedFile } from './export3d';

export type ModelFormat = 'glb' | 'vrm';

/** One completed file per page. A failed or late build must never replace it. */
export class ModelDownload {
  status: 'idle' | 'building' | 'ready' | 'failed' = 'idle';
  latest?: { url: string; filename: string; format: ModelFormat; seed: string };

  async prepare(format: ModelFormat, build: () => Promise<ExportedFile>): Promise<boolean> {
    if (this.status === 'building') return false;
    this.status = 'building';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('3D export timed out')), 30000);
      });
      const { bytes, seed } = await Promise.race([build(), timeout]);
      if (!bytes.byteLength) throw new Error('Empty 3D file');
      const data = bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : bytes.slice();
      const file = new Blob([data], { type: 'model/gltf-binary' });
      const url = URL.createObjectURL(file);
      const previous = this.latest;
      this.latest = { url, filename: `fitting-room-character.${format}`, format, seed };
      if (previous) URL.revokeObjectURL(previous.url);
      this.status = 'ready';
      return true;
    } catch {
      this.status = 'failed';
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
