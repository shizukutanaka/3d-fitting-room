// Motion export support for a locally composited canvas.

export const VIDEO_MIME_CANDIDATES: readonly string[] = [
  // H.264 MP4 travels farthest when the browser exposes it. Chrome's
  // bare video/mp4 support may still choose VP9, so prefer explicit
  // WebM before that ambiguous fallback.
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=h264',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
];

/** First recorder MIME the browser accepts, or null when motion
 *  export should gracefully stay unavailable. */
export function pickVideoMimeType(
  isSupported: (mimeType: string) => boolean,
  candidates: readonly string[] = VIDEO_MIME_CANDIDATES,
): string | null {
  for (const mimeType of candidates) {
    if (isSupported(mimeType)) return mimeType;
  }
  return null;
}

export function videoExtension(mimeType: string): 'mp4' | 'webm' {
  return mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
}

/** Playback and both download attempts share one URL, valid until the next complete take. */
export function keepVideo(link: Pick<HTMLAnchorElement, 'href' | 'download'>, clip: Blob): void {
  const previous = link.href;
  link.href = URL.createObjectURL(clip);
  link.download = `3d-fitting-room.${videoExtension(clip.type)}`;
  if (previous) URL.revokeObjectURL(previous);
}

const DURATION_MS = 4200;

/** A false draw result invalidates the whole clip, including buffered frames. */
export async function recordVideo(
  canvas: HTMLCanvasElement,
  mimeType: string,
  signal: AbortSignal,
  draw: (progress: number) => boolean,
): Promise<Blob | null> {
  if (signal.aborted) return null;
  const stream = canvas.captureStream(30);
  let recorder: MediaRecorder | undefined;
  let frame = 0;
  let timer = 0;
  try {
    const media = new MediaRecorder(stream, { mimeType });
    recorder = media;
    const chunks: Blob[] = [];
    return await new Promise<Blob | null>((resolve, reject) => {
      let complete = false;
      media.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };
      media.onerror = () => reject(new Error('Video recorder failed'));
      media.onstop = () => {
        if (!complete || signal.aborted) resolve(null);
        else if (!chunks.length) reject(new Error('Video recorder produced no data'));
        else resolve(new Blob(chunks, { type: mimeType }));
      };
      signal.addEventListener('abort', () => resolve(null), { once: true });
      const start = performance.now();
      const copy = () => {
        try {
          if (!draw(Math.min(1, (performance.now() - start) / DURATION_MS))) {
            resolve(null);
            return;
          }
          frame = requestAnimationFrame(copy);
        } catch (error) {
          reject(error);
        }
      };
      media.start(250);
      copy();
      timer = window.setTimeout(() => {
        cancelAnimationFrame(frame);
        if (media.state === 'inactive') return resolve(null);
        try {
          complete = true;
          media.stop();
          timer = window.setTimeout(() => reject(new Error('Video encoding timed out')), 10000);
        } catch (error) {
          reject(error);
        }
      }, DURATION_MS);
    });
  } finally {
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    } finally {
      for (const track of stream.getTracks()) track.stop();
    }
  }
}
