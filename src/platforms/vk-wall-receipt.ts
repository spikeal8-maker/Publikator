import { PlatformError, UnverifiedPublication } from './types.js';

function id(value: unknown, signed = false): string {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) return '';
  const raw = String(value);
  return (signed ? /^-?[1-9]\d{0,18}$/ : /^[1-9]\d{0,18}$/).test(raw) ? raw : '';
}

export function photoReference(photo: any): string {
  const owner = id(photo?.owner_id, true);
  const photoId = id(photo?.id);
  if (!owner || !photoId) throw new PlatformError('VK: photos.saveWallPhoto не подтвердил идентификатор фотографии.');
  return 'photo' + owner + '_' + photoId;
}

function matches(data: any, owner: string, postId: string, expected: string[]): boolean {
  const posts = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(posts) || posts.length !== 1) return false;
  const post = posts[0];
  if (id(post?.owner_id, true) !== owner || id(post?.id) !== postId ||
      post.is_deleted || post.is_expired || !Array.isArray(post.attachments)) return false;
  const photos = post.attachments.filter((item: any) => item?.type === 'photo');
  return photos.length === expected.length && photos.every((item: any, i: number) =>
    photoReference(item.photo) === expected[i]);
}

// Only the read may be repeated. An ID plus a failed read never permits reposting.
export async function verifyVkWallPhotos(
  owner: string, rawId: unknown, attachments: string[], read: (key: string) => Promise<unknown>
): Promise<void> {
  const expected = attachments.filter(item => item.startsWith('photo'));
  if (!expected.length) return;
  const postId = id(rawId);
  if (!postId || !id(owner, true)) {
    throw new PlatformError('VK: проверьте запись на стене. Не получен корректный номер записи.', { outcomeUnknown: true });
  }
  const key = owner + '_' + postId;
  const url = 'https://vk.com/wall' + key;
  let reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 900));
    try {
      if (matches(await read(key), owner, postId, expected)) return;
      reason = 'VK не подтвердил все фотографии в нужном порядке.';
    } catch (error) {
      const code = error instanceof PlatformError && typeof error.code === 'number' && Number.isSafeInteger(error.code)
        ? error.code : undefined;
      reason = 'Не удалось проверить фото через wall.getById' + (code ? ' (код ' + code + ')' : '') + '.';
      if (code && error instanceof PlatformError && !error.retryable) break;
    }
  }
  throw new UnverifiedPublication(reason + ' Проверьте запись вручную ' + url, postId, url);
}
