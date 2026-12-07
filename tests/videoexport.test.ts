import { describe, expect, it } from 'vitest';
import { VIDEO_MIME_CANDIDATES, pickVideoMimeType, videoExtension } from '../src/videoexport';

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
