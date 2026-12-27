import type { PublishInput } from './types.js';

// Deliberately absent from the live publisher registry. Input is a single
// immutable frame from the target revision, never credentials or file paths.
export function maxPersonalStoryFrame(input: PublishInput, owner: number, destination: string) {
  if (destination !== 'PERSONAL' || !Number.isSafeInteger(owner) || owner <= 0 ||
      input.publicationKind !== 'STORY' || input.media.length !== 1 || input.text.trim()) {
    throw new Error('Нужна одна история личного профиля без отдельной подписи');
  }
  const frame = input.media[0]!;
  if (frame.post_id !== input.postId || frame.width !== 1080 || frame.height !== 1920 ||
      !/^[a-f0-9]{64}$/.test(frame.sha256)) {
    throw new Error('Проверьте версию и размер кадра 1080 × 1920');
  }
  const video = frame.mime_type === 'video/mp4';
  if (video ? (frame.video_codec !== 'h264' || (frame.audio_codec && frame.audio_codec !== 'aac') ||
      !Number.isSafeInteger(frame.duration_ms) || (frame.duration_ms ?? 0) <= 0)
    : frame.mime_type !== 'image/jpeg') {
    throw new Error('Нужен JPEG или MP4 H.264 с AAC либо без звука');
  }
  return Object.freeze({ kind: 'STORY', destination, owner, width: frame.width,
    height: frame.height, mime: frame.mime_type, sha256: frame.sha256,
    durationMs: video ? frame.duration_ms : null });
}
