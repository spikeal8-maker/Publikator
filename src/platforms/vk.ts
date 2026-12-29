import { verifyVkWallPhotos, photoReference } from './vk-wall-receipt.js';
import { assertVkStory, publishVkStoryUnit } from './vk-story.js';
import { miniClientId, miniPhotoExpired, vkMiniErrors, VkMiniError, type VkMiniGrant } from './vk-mini.js';
import fs from 'node:fs/promises';
import { mediaAbsolutePath } from '../media.js';
import type { MediaRow } from '../media.js';
import type { PublishInput, PublishResult, SocialPublisher } from './types.js';
import { PlatformError, requireString, responseJson } from './types.js';
import { compileLiteralPlainText } from '../platform-text.js';
import { vkFetch } from './vk-transport.js';
import { vkPhotoDispatcher } from './vk-photo-gateway.js';

const VK_RETRYABLE_CODES = new Set([1, 6, 9, 10, 29]);
const VK_REQUEST_TIMEOUT_MS = 30_000;

export type VkDestinationKind = 'PERSONAL' | 'COMMUNITY';

export type VkDestination = {
  kind: VkDestinationKind;
  id: string;
  ownerId: string;
};

type VkCallOptions = {
  publicPost?: boolean;
  readTimeoutMs?: number;
};

function normalizePositiveVkId(value: unknown, kind: 'user' | 'community'): string {
  let raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error(`VK: не указан ${kind === 'community' ? 'ID сообщества' : 'ID личной страницы'}`);

  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      raw = url.pathname.split('/').filter(Boolean)[0] || '';
    } catch {
      throw new Error('VK: некорректная ссылка назначения');
    }
  }

  raw = raw.replace(/^@/, '');
  if (kind === 'community') raw = raw.replace(/^(?:club|public|event)/i, '').replace(/^-/, '');
  else raw = raw.replace(/^id/i, '').replace(/^\+/, '');

  if (!/^\d+$/.test(raw) || BigInt(raw) <= 0n) {
    throw new Error(`VK: ${kind === 'community' ? 'ID сообщества' : 'ID личной страницы'} должен быть положительным числом`);
  }
  return BigInt(raw).toString();
}

export function normalizeVkCommunityId(value: unknown): string {
  return normalizePositiveVkId(value, 'community');
}

export function normalizeVkUserId(value: unknown): string {
  return normalizePositiveVkId(value, 'user');
}

export function vkDestinationKind(credentials: Record<string, unknown>): VkDestinationKind {
  const explicit = typeof credentials.destinationKind === 'string' ? credentials.destinationKind.trim().toUpperCase() : '';
  if (explicit) {
    if (explicit !== 'PERSONAL' && explicit !== 'COMMUNITY') {
      throw new Error(`VK: неизвестный destinationKind ${explicit}`);
    }
    return explicit;
  }
  if (credentials.groupId !== undefined && credentials.groupId !== null && String(credentials.groupId).trim()) return 'COMMUNITY';
  if (credentials.userId !== undefined && credentials.userId !== null && String(credentials.userId).trim()) return 'PERSONAL';
  throw new Error('VK: не указано назначение публикации');
}

export function resolveVkDestination(credentials: Record<string, unknown>): VkDestination {
  const kind = vkDestinationKind(credentials);
  if (kind === 'COMMUNITY') {
    const id = normalizeVkCommunityId(credentials.groupId);
    return { kind, id, ownerId: `-${id}` };
  }
  const id = normalizeVkUserId(credentials.userId);
  return { kind, id, ownerId: id };
}

function isVideoPublication(input: PublishInput): boolean {
  return input.contentFormat === 'VIDEO';
}

function preparationError(error: unknown, context: string): PlatformError {
  if (error instanceof PlatformError) {
    return new PlatformError(`${context}: ${error.message}`, {
      retryable: error.retryable || error.outcomeUnknown || error.status === 408 || (error.status !== undefined && error.status >= 500),
      outcomeUnknown: false,
      status: error.status,
      code: error.code
    });
  }
  return new PlatformError(`${context}: ${error instanceof Error ? error.message : String(error)}`, {
    retryable: true,
    outcomeUnknown: false
  });
}

function publicPostError(error: unknown, context: string): PlatformError {
  if (error instanceof PlatformError) return error;
  return new PlatformError(`${context}: ${error instanceof Error ? error.message : String(error)}`, {
    retryable: false,
    outcomeUnknown: true
  });
}

export async function vkCall(method: string, params: Record<string, string>, options: VkCallOptions = {}): Promise<any> {
  try {
    const body = new URLSearchParams(params);
    const response = await vkFetch(`https://api.vk.com/method/${method}`, {
      method: 'POST',
      body, redirect: 'error',
      signal: AbortSignal.timeout(options.readTimeoutMs ?? VK_REQUEST_TIMEOUT_MS)
    });
    const payload = await responseJson(response, `VK ${method}`);
    if (payload.error) {
      const code = Number(payload.error.error_code || 0);
      throw new PlatformError(`VK ${method}: ${code} ${payload.error.error_msg}`, {
        retryable: VK_RETRYABLE_CODES.has(code),
        outcomeUnknown: false,
        code
      });
    }
    return payload.response;
  } catch (error) {
    if (options.publicPost) throw publicPostError(error, `VK ${method}`);
    throw preparationError(error, `VK ${method} — подготовительная фаза`);
  }
}

async function readPublicationMedia(mediaPath: string, label = 'изображение'): Promise<Buffer> {
  try {
    return await fs.readFile(mediaPath);
  } catch (error) {
    throw new PlatformError(`VK: локальное ${label} недоступно до внешнего POST: ${error instanceof Error ? error.message : String(error)}`, {
      retryable: false,
      outcomeUnknown: false
    });
  }
}

function isVkPhotoServer(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && !u.hash &&
      u.pathname !== '/' && /^(?:[a-z0-9-]+\.)+vk\.(?:com|ru)$/.test(u.hostname);
  } catch { return false; }
}

async function uploadWallImage(uploadUrl: string, bytes: Buffer): Promise<any> {
  const dispatcher = vkPhotoDispatcher();
  try {
    const blobBytes = new Uint8Array(bytes.byteLength);
    blobBytes.set(bytes);
    const form = new FormData();
    form.set('photo', new Blob([blobBytes], { type: 'image/jpeg' }), 'image.jpg');
    const init = {
      method: 'POST', redirect: 'error' as const, body: form,
      signal: AbortSignal.timeout(VK_REQUEST_TIMEOUT_MS)
    };
    const uploadResponse = dispatcher
      ? await fetch(new URL(uploadUrl), { ...init, dispatcher } as RequestInit)
      : await vkFetch(uploadUrl, init);
    return await responseJson(uploadResponse, 'VK upload image');
  } catch (error) {
    throw preparationError(error, 'VK upload image — подготовительная фаза');
  } finally {
    await dispatcher?.close();
  }
}

async function uploadVideoFile(uploadUrl: string, bytes: Buffer, originalName: string): Promise<any> {
  try {
    const blobBytes = new Uint8Array(bytes.byteLength);
    blobBytes.set(bytes);
    const form = new FormData();
    const filename = originalName.toLowerCase().endsWith('.mp4') ? originalName : `${originalName}.mp4`;
    form.set('video_file', new Blob([blobBytes], { type: 'video/mp4' }), filename);
    const uploadResponse = await vkFetch(uploadUrl, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(VK_REQUEST_TIMEOUT_MS)
    });
    const uploaded = await responseJson(uploadResponse, 'VK upload video');
    if (uploaded?.error) {
      throw new PlatformError(`VK upload video: ${typeof uploaded.error === 'string' ? uploaded.error : JSON.stringify(uploaded.error)}`, {
        retryable: false,
        outcomeUnknown: false
      });
    }
    return uploaded;
  } catch (error) {
    throw preparationError(error, 'VK upload video — подготовительная фаза');
  }
}

function assertFeedVideo(input: PublishInput): MediaRow {
  if (input.publicationKind && input.publicationKind !== 'FEED') {
    throw new Error(`VK: CX3-008C поддерживает только FEED/VIDEO, получен ${input.publicationKind}/${input.contentFormat}`);
  }
  if (input.media.length !== 1) throw new Error('VK: FEED/VIDEO требует ровно один video asset');
  const media = input.media[0]!;
  if (media.mime_type !== 'video/mp4') throw new Error(`VK: FEED/VIDEO требует video/mp4, получен ${media.mime_type}`);
  if (media.video_codec && media.video_codec.toLowerCase() !== 'h264') {
    throw new Error(`VK: canonical video должен быть H.264, получен ${media.video_codec}`);
  }
  if (media.audio_codec && media.audio_codec.toLowerCase() !== 'aac') {
    throw new Error(`VK: canonical audio должен быть AAC либо отсутствовать, получен ${media.audio_codec}`);
  }
  if (media.container && media.container.toLowerCase() !== 'mp4') {
    throw new Error(`VK: canonical video container должен быть MP4, получен ${media.container}`);
  }
  return media;
}

export async function checkVkCommunityTextAccess(credentials: Record<string, unknown>): Promise<void> {
  const destination = resolveVkDestination(credentials);
  if (destination.kind !== 'COMMUNITY') throw new Error('VK: ключ сообщества не публикует на личную страницу');
  const common = {
    access_token: requireString(credentials, 'accessToken'),
    v: typeof credentials.apiVersion === 'string' && credentials.apiVersion.trim() ? credentials.apiVersion.trim() : '5.199'
  };
  const permissions = await vkCall('groups.getTokenPermissions', common);
  if (!Array.isArray(permissions?.permissions) || !permissions.permissions.some((item: any) => item?.name === 'wall')) {
    throw new Error('VK: у ключа сообщества не подтверждено право wall');
  }
  // Omitting group_id asks VK for the community bound to this credential.
  const response = await vkCall('groups.getById', { ...common, fields: 'screen_name' });
  const group = Array.isArray(response) ? response[0] : response?.groups?.[0] ?? response?.items?.[0];
  if (!group?.id || normalizeVkCommunityId(group.id) !== destination.id) {
    throw new Error('VK: выбранное сообщество не совпадает с сообществом ключа');
  }
}

export async function checkVkPhotoUploadAccess(credentials: Record<string, unknown>): Promise<{ userId: string }> {
  const mini = credentials.vkMiniGrant as VkMiniGrant | undefined;
  if (mini && miniPhotoExpired(mini)) throw new Error(vkMiniErrors.VK_MINI_EXPIRED);
  const destination = resolveVkDestination(credentials);
  const common = {
    access_token: requireString(credentials, 'uploadAccessToken'),
    v: typeof credentials.apiVersion === 'string' && credentials.apiVersion.trim() ? credentials.apiVersion.trim() : '5.199'
  };
  // Only the server-side OAuth exchange can attach a Mini App grant. VK may
  // decline the generic mask for that profile even when the photo API works.
  if (mini) {
    if (destination.kind !== 'COMMUNITY' || !mini.clientId || mini.clientId !== miniClientId(mini.ownerSelected === true ? mini.clientId : undefined) ||
        !mini.userId || common.access_token === credentials.accessToken) throw new VkMiniError('VK_MINI_OWNER');
  } else {
    const mask = await vkCall('account.getAppPermissions', common);
    if (typeof mask !== 'number' || !Number.isSafeInteger(mask) || mask < 0) {
      throw new Error('VK account.getAppPermissions: ключ загрузки не подтвердил доступ к фото.');
    }
  }
  const users = await vkCall('users.get', { ...common, fields: 'screen_name' });
  if (!Array.isArray(users) || users.length !== 1 || !users[0]?.id) {
    throw new Error('VK users.get: не удалось подтвердить владельца ключа загрузки.');
  }
  const userId = normalizeVkUserId(users[0].id);
  if (mini && userId !== mini.userId) throw new VkMiniError('VK_MINI_OWNER');
  const server = await vkCall('photos.getWallUploadServer', {
    ...common, ...(destination.kind === 'COMMUNITY' ? { group_id: destination.id } : {})
  });
  if (!server?.upload_url || ((mini || process.env.PUBLIKATOR_SEARCH_GATEWAY?.trim()) && !isVkPhotoServer(server.upload_url))) {
    throw new Error('VK photos.getWallUploadServer: нет подтверждённого адреса загрузки фото.');
  }
  return { userId };
}


/** Read-only USER scope and destination checks; never reserves or publishes a video. */
export async function checkVkVideoUploadAccess(credentials: Record<string, unknown>): Promise<{ userId: string }> {
  const destination = resolveVkDestination(credentials);
  const common = {
    access_token: requireString(credentials, credentials.authKind === 'COMMUNITY' ? 'uploadAccessToken' : 'accessToken'),
    v: typeof credentials.apiVersion === 'string' ? credentials.apiVersion : '5.199'
  };
  const mask = await vkCall('account.getAppPermissions', common);
  if (!Number.isSafeInteger(mask) || !(Number(mask) & 16)) throw new Error('VK: нужен пользовательский ключ с правом video.');
  const users = await vkCall('users.get', common);
  const userId = normalizeVkUserId(Array.isArray(users) ? users[0]?.id : undefined);
  if (destination.kind === 'PERSONAL' && destination.id !== userId) throw new Error('VK: личная стена не совпадает с владельцем ключа.');
  if (destination.kind === 'COMMUNITY') {
    const response = await vkCall('groups.getById', { ...common, group_id: destination.id, fields: 'screen_name' });
    const group = Array.isArray(response) ? response[0] : response?.groups?.[0] ?? response?.items?.[0];
    if (!group?.id || normalizeVkCommunityId(group.id) !== destination.id || !(group.is_admin === 1 || group.is_admin === true || Number(group.admin_level) > 0)) {
      throw new Error('VK: пользовательский ключ не подтвердил управление выбранным сообществом.');
    }
  }
  return { userId };
}

function assertTextPublication(input: PublishInput): void {
  if (input.publicationKind && input.publicationKind !== 'FEED') throw new Error('VK: текстовый пост поддерживается только в ленте');
  if (input.media.length !== 0) throw new Error('VK: текстовый пост не должен содержать вложения');
  if (!input.text.trim()) throw new Error('VK: введите текст публикации');
}

function assertImagePublication(input: PublishInput): void {
  if (input.contentFormat && !['IMAGE', 'CAROUSEL'].includes(input.contentFormat)) {
    throw new Error(`VK: текущий adapter не поддерживает ${input.publicationKind || 'FEED'}/${input.contentFormat}`);
  }
  if (input.media.length < 1) throw new Error('VK: требуется минимум одно изображение');
  for (const media of input.media) {
    if (media.mime_type === 'video/mp4' && input.contentFormat === 'CAROUSEL') assertFeedVideo({ ...input, contentFormat: 'VIDEO', media: [media] });
    else if (media.mime_type !== 'image/jpeg') throw new Error('VK: допустимы JPEG и MP4');
  }
}

async function prepareImageAttachments(
  input: PublishInput,
  common: Record<string, string>,
  destination: VkDestination
): Promise<string[]> {
  const attachments: string[] = [];
  for (const media of input.media) {
    const server = await vkCall('photos.getWallUploadServer', destination.kind === 'COMMUNITY'
      ? { ...common, group_id: destination.id }
      : { ...common });
    if (!server?.upload_url || ((input.credentials.vkMiniGrant || process.env.PUBLIKATOR_SEARCH_GATEWAY?.trim()) && !isVkPhotoServer(server.upload_url))) {
      throw new PlatformError('VK: photos.getWallUploadServer не вернул upload_url', {
        retryable: false,
        outcomeUnknown: false
      });
    }

    const bytes = await readPublicationMedia(mediaAbsolutePath(media));
    const uploaded = await uploadWallImage(String(server.upload_url), bytes);
    if (uploaded?.server === undefined || uploaded?.photo === undefined || uploaded?.hash === undefined) {
      throw new PlatformError('VK upload image: нет подтверждения загрузки фотографии', {
        retryable: false,
        outcomeUnknown: false
      });
    }

    const saved = await vkCall('photos.saveWallPhoto', {
      ...common,
      ...(destination.kind === 'COMMUNITY' ? { group_id: destination.id } : { user_id: destination.id }),
      server: String(uploaded.server),
      photo: String(uploaded.photo),
      hash: String(uploaded.hash)
    });
    attachments.push(photoReference(Array.isArray(saved) && saved.length === 1 ? saved[0] : null));
  }
  return attachments;
}

async function prepareVideoAttachment(
  input: PublishInput,
  common: Record<string, string>,
  destination: VkDestination
): Promise<string> {
  const media = assertFeedVideo(input);
  const bytes = await readPublicationMedia(mediaAbsolutePath(media), 'видео');
  const saved = await vkCall('video.save', {
    ...common,
    ...(destination.kind === 'COMMUNITY' ? { group_id: destination.id } : {}),
    name: input.title,
    wallpost: '0'
  });
  if (!saved?.upload_url || saved.video_id === undefined || saved.owner_id === undefined) {
    throw new PlatformError(`VK: video.save вернул неполный ответ: ${JSON.stringify(saved)}`, {
      retryable: false,
      outcomeUnknown: false
    });
  }

  const videoId = Number(saved.video_id);
  const ownerId = Number(saved.owner_id);
  if (!Number.isInteger(videoId) || videoId < 1 || !Number.isInteger(ownerId) || ownerId === 0) {
    throw new PlatformError(`VK: video.save вернул некорректные owner_id/video_id: ${JSON.stringify(saved)}`, {
      retryable: false,
      outcomeUnknown: false
    });
  }

  const uploaded = await uploadVideoFile(String(saved.upload_url), bytes, media.original_name);
  if (uploaded?.video_id !== undefined && Number(uploaded.video_id) !== videoId) {
    throw new PlatformError(`VK upload video: video_id ${uploaded.video_id} не совпадает с video.save ${videoId}`, {
      retryable: false,
      outcomeUnknown: false
    });
  }
  if (uploaded?.size !== undefined && (!Number.isFinite(Number(uploaded.size)) || Number(uploaded.size) <= 0)) {
    throw new PlatformError(`VK upload video: сервер вернул некорректный size ${uploaded.size}`, {
      retryable: false,
      outcomeUnknown: false
    });
  }
  return `video${ownerId}_${videoId}`;
}

export const vkPublisher: SocialPublisher = {
  platform: 'vk',
  publishUnit(input, index) { return publishVkStoryUnit(input, index, vkCall); },
  validate(input) {
    if (input.publicationKind === 'STORY') {
      if (input.contentFormat !== 'STORY_SEQUENCE') throw new PlatformError('VK: формат поста используется только в ленте. Выберите «История VK».');
      assertVkStory(input);
      return;
    }
    requireString(input.credentials, 'accessToken');
    if (input.credentials.authKind === 'COMMUNITY') {
      if (isVideoPublication(input) || input.media.some(media => media.mime_type === 'video/mp4')) {
        if (input.credentials.videoPublishReady !== true || !input.credentials.videoUploadUserId) throw new Error('VK: добавьте проверенный пользовательский ключ с правом video в разделе «Соцсети».');
        requireString(input.credentials, 'uploadAccessToken');
      }
      if (input.media.some(media => media.mime_type.startsWith('image/')) ||
          (!input.media.length && input.contentFormat !== 'TEXT_ONLY' && !isVideoPublication(input))) {
        if (input.publicationKind && input.publicationKind !== 'FEED') throw new Error('VK: связка ключей поддерживает фото только в ленте');
        if (!['IMAGE', 'CAROUSEL'].includes(input.contentFormat || 'IMAGE')) throw new Error('VK: связка ключей поддерживает текст, фото и карусель в ленте');
        if (input.credentials.photoPublishReady !== true || !input.credentials.uploadUserId) {
          throw new Error(`VK: загрузка фото требует пользовательский ключ. ${input.credentials.photoSetupError || 'Добавьте проверенный ключ загрузки в разделе «Соцсети».'}`);
        }
        requireString(input.credentials, 'uploadAccessToken');
      }
      if (input.credentials.textPublishReady !== true) throw new Error('VK: включите ключ после проверки сообщества и права wall');
      const destination = resolveVkDestination(input.credentials);
      if (destination.kind !== 'COMMUNITY' || destination.id !== input.credentials.tokenGroupId) {
        throw new Error('VK: выбранное сообщество не совпадает с сообществом ключа');
      }
    }
    if (input.credentials.authKind === 'PENDING') {
      throw new Error('VK: сохранённый ключ ещё не проверен для публикации');
    }
    resolveVkDestination(input.credentials);
    if (input.contentFormat === 'TEXT_ONLY') assertTextPublication(input);
    else if (isVideoPublication(input)) assertFeedVideo(input);
    else assertImagePublication(input);
  },
  async publish(input: PublishInput): Promise<PublishResult> {
    if (input.publicationKind === 'STORY') throw new PlatformError('Используйте отдельную отправку кадров истории.');
    this.validate(input);
    const accessToken = requireString(input.credentials, 'accessToken');
    const destination = resolveVkDestination(input.credentials);
    const apiVersion = typeof input.credentials.apiVersion === 'string' && input.credentials.apiVersion.trim()
      ? input.credentials.apiVersion.trim()
      : '5.199';
    const common = { access_token: accessToken, v: apiVersion };
    let imageCommon = common;
    if (input.credentials.authKind === 'COMMUNITY') {
      await checkVkCommunityTextAccess(input.credentials);
      if (input.media.some(media => media.mime_type === 'video/mp4')) {
        const checked = await checkVkVideoUploadAccess(input.credentials);
        if (checked.userId !== input.credentials.videoUploadUserId) throw new Error('VK: владелец ключа видео изменился; проверьте подключение снова.');
        imageCommon = { ...common, access_token: requireString(input.credentials, 'uploadAccessToken') };
      }
      if (input.media.some(media => media.mime_type.startsWith('image/'))) {
        const checked = await checkVkPhotoUploadAccess(input.credentials);
        if (checked.userId !== input.credentials.uploadUserId) throw new Error('VK: владелец ключа загрузки изменился; повторите проверку подключения');
        imageCommon = { ...common, access_token: requireString(input.credentials, 'uploadAccessToken') };
      }
    }
    const attachments: string[] = [];
    for (const media of input.media) {
      if (media.mime_type === 'video/mp4') attachments.push(await prepareVideoAttachment({ ...input, contentFormat: 'VIDEO', media: [media] }, imageCommon, destination));
      else attachments.push(...await prepareImageAttachments({ ...input, media: [media] }, imageCommon, destination));
    }

    const context = input.media.length ? 'media_caption' : 'text';
    const compilation = input.textCompilation ?? compileLiteralPlainText('vk', input.text, context);
    if (compilation.platform !== 'vk' || compilation.transport.kind !== 'plain') {
      throw new Error('VK: unsupported text compilation transport');
    }
    const posted = await vkCall('wall.post', {
      ...common,
      owner_id: destination.ownerId,
      ...(destination.kind === 'COMMUNITY' ? { from_group: '1' } : {}),
      message: compilation.transport.text,
      attachments: attachments.join(','),
      guid: `${input.postId}:${destination.ownerId}`
    }, { publicPost: true });
    const postId = posted?.post_id;
    // The user who uploaded the photos can read the wall. The group key is for wall.post.
    await verifyVkWallPhotos(destination.ownerId, postId, attachments, posts =>
      vkCall('wall.getById', { ...imageCommon, posts, extended: '0' }, { readTimeoutMs: 5000 }));
    if (!postId) {
      throw new PlatformError(`VK: wall.post не вернул post_id: ${JSON.stringify(posted)}`, {
        retryable: false,
        outcomeUnknown: true
      });
    }
    return {
      externalId: String(postId),
      externalUrl: `https://vk.com/wall${destination.ownerId}_${postId}`,
      raw: posted
    };
  }
};
