// Motion export support. The recorder itself is wired in main.ts
// because it needs the live canvas; this module keeps the browser
// capability decisions small and testable.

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
