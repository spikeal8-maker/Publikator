import { isIPv4 } from 'node:net';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { Agent } from 'undici';
import { mediaAbsolutePath } from '../media.js';
import { PlatformError, requireString, type PublishInput, type PublishResult } from './types.js';

type Call = (method: string, params: Record<string, string>, options?: { publicPost?: boolean }) => Promise<any>;

export function assertVkStory(input: PublishInput): string {
  const c = input.credentials;
  const group = requireString(c, 'groupId');
  if (input.publicationKind !== 'STORY' || input.contentFormat !== 'STORY_SEQUENCE' ||
      c.authKind !== 'COMMUNITY' || c.destinationKind !== 'COMMUNITY' || c.tokenGroupId !== group ||
      !/^[1-9]\d{0,17}$/.test(group) || c.storyPublishReady !== true) {
    throw new PlatformError('VK: выберите проверенное сообщество с правом публикации историй.');
  }
  if (input.text.trim()) throw new PlatformError('Добавьте надпись на саму фотографию. У истории VK нет отдельной подписи.');
  if (!input.media.length || input.media.length > 10 ||
      input.media.some(m => m.mime_type !== 'image/jpeg' || m.width !== 1080 || m.height !== 1920 ||
        !Number.isSafeInteger(m.size_bytes) || m.size_bytes < 1 || m.size_bytes > 10_000_000)) {
    throw new PlatformError('История VK принимает от 1 до 10 кадров JPEG 1080 × 1920 до 10 МБ каждый.');
  }
  requireString(c, 'accessToken');
  return group;
}

// add_to_news makes the story visible to subscribers in Stories. No wall.post,
// direct messages, user_ids or feed cross-post. The signed URL is never persisted.
export async function vkStoryServer(call: Call, common: Record<string, string>, group: string): Promise<URL> {
  const server = await call('stories.getPhotoUploadServer', { ...common, group_id: group, add_to_news: '1' });
  const url = new URL(server?.upload_url);
  if (url.origin !== 'https://pu.vk.com' || url.username || url.password || url.hash ||
      !url.pathname.endsWith('/upload.php')) {
    throw new PlatformError('VK: неподтверждённый адрес загрузки истории.');
  }
  return url;
}

async function upload(url: URL, bytes: Buffer): Promise<string> {
  const gateway = process.env.PUBLIKATOR_SEARCH_GATEWAY?.trim();
  if (gateway && (!isIPv4(gateway) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(gateway))) {
    throw new PlatformError('VK: проверьте адрес внутреннего шлюза.');
  }
  // Same private SNI route as VK ID. TLS hostname verification remains enabled.
  const dispatcher = gateway ? new Agent({ connect: { lookup: ((_host: string, opts: any, cb: any) =>
    opts?.all ? cb(null, [{ address: gateway, family: 4 }]) : cb(null, gateway, 4)) as any } }) : undefined;
  try {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'story.jpg');
    const response = await fetch(url, {
      method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(45_000), dispatcher
    } as RequestInit);
    if (!response.ok) throw new PlatformError('VK: не удалось загрузить кадр.', { status: response.status });
    const data: any = await response.json();
    const result = data?.response?.upload_result;
    if (data?.error || typeof result !== 'string' || !result.trim() || result.length > 100_000 || /[,\r\n]/.test(result)) {
      throw new PlatformError('VK: нет подтверждения приёма кадра.');
    }
    return result;
  } finally {
    await dispatcher?.close();
  }
}

export async function publishVkStoryUnit(input: PublishInput, index: number, call: Call): Promise<PublishResult> {
  let phase = 'проверка кадра';
  let saving = false;
  try {
    const group = assertVkStory(input);
    const frame = input.media[index];
    if (!Number.isInteger(index) || !frame) throw new PlatformError('VK: неизвестный кадр.');
    const bytes = await fs.readFile(mediaAbsolutePath(frame));
    if (bytes.length !== frame.size_bytes || createHash('sha256').update(bytes).digest('hex') !== frame.sha256) {
      throw new PlatformError('VK: файл кадра изменился.');
    }
    const common = { access_token: requireString(input.credentials, 'accessToken'), v: '5.199' };
    phase = 'проверка доступа к историям';
    const perms = await call('groups.getTokenPermissions', common);
    if (!perms?.permissions?.some((x: any) => x.name === 'stories')) throw new PlatformError('VK: нет права stories.');
    phase = 'проверка сообщества';
    const groups = await call('groups.getById', { ...common, fields: 'screen_name' });
    const bound = Array.isArray(groups) ? groups : groups?.groups ?? groups?.items;
    if (!Array.isArray(bound) || bound.length !== 1 || String(bound[0]?.id) !== group) throw new PlatformError('VK: неверный владелец.');
    phase = 'получение адреса загрузки';
    const server = await vkStoryServer(call, common, group);
    phase = 'загрузка фотографии';
    const result = await upload(server, bytes);
    phase = 'сохранение истории';
    saving = true;
    const saved = await call('stories.save', { ...common, upload_results: result }, { publicPost: true });
    const items = saved?.items;
    const item = items?.[0];
    if (!Array.isArray(items) || items.length !== 1 || String(item?.owner_id) !== '-' + group ||
        !/^[1-9]\d{0,18}$/.test(String(item?.id)) || item.is_deleted || item.is_expired ||
        (item.type && item.type !== 'photo')) {
      throw new PlatformError('VK: проверьте результат публикации вручную.', { outcomeUnknown: true });
    }
    const externalId = '-' + group + '_' + item.id;
    return { externalId, externalUrl: 'https://vk.com/story' + externalId };
  } catch (error) {
    // Provider errors can echo the signed upload URL or request. Keep only numeric codes.
    const code = error instanceof PlatformError && typeof error.code === 'number' && error.code > 0 ? error.code : undefined;
    const unknown = saving && (!code || !(error instanceof PlatformError) || error.outcomeUnknown);
    throw new PlatformError('История VK, ' + phase + (code ? ' (код ' + code + ')' : '') +
      (unknown ? '. Проверьте опубликованные истории перед повтором.' : '. Отправка остановлена.'), {
      code, outcomeUnknown: unknown, retryable: false
    });
  }
}
