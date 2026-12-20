import { createHash, randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { Agent } from 'undici';
import { config } from '../config.js';

// Public VK ID web client. Never send a legacy app secret to VK ID.
const VK_ID = 'https://id.vk.ru';
export const vkIdErrors = {
  VK_ID_CONSENT: 'VK не выдал запрошенные права. Проверьте доступ приложения к методам VK и повторите вход.',
  VK_ID_EXCHANGE: 'VK ID не подтвердил вход. Проверьте ID приложения и точный адрес возврата. Начните вход заново.',
  VK_ID_NETWORK: 'Сервер не получил ответ от VK ID. Повторите подключение позже.',
  VK_ID_PHOTOS_SCOPE: 'Вход в VK выполнен. Приложение не получило право на фото (photos). VK API подтвердил отсутствие права. Проверка загрузки не запускалась. Прежнее подключение сохранено.',
  VK_ID_API_PROFILE: 'Вход в VK выполнен. VK API отклонил запрос для этого типа профиля (ошибка 1051). Запросите у VK доступ к публикации фото. Прежнее подключение сохранено.',
  VK_ID_PERMISSIONS: 'Вход в VK выполнен. Не удалось подтвердить права пользователя через account.getAppPermissions. Прежнее подключение сохранено.',
  VK_ID_GROUP_ACCESS: 'Вход в VK выполнен. VK не дал проверить сообщество через groups.getById. Проверьте права приложения и доступ к группе. Прежнее подключение сохранено.',
  VK_ID_API_NETWORK: 'Вход в VK выполнен. Проверка прав в VK API временно недоступна. Повторите позже. Прежнее подключение сохранено.',
  VK_ID_UPLOAD_DENIED: 'Вход в VK выполнен. VK отказал в загрузке фото на выбранную стену при вызове photos.getWallUploadServer. Прежнее подключение сохранено.',
  VK_ID_PHOTOS: 'Не удалось подтвердить загрузку фото для выбранной стены. Прежнее подключение сохранено.',
  VK_ID_WALL: 'VK не выдал право wall для выбранной стены. Проверьте разрешения приложения.',
  VK_ID_OWNER: 'VK не подтвердил владельца или права управления этой стеной. Проверьте профиль и выбранное сообщество.',
  VK_ID_CONFLICT: 'Подключение или очередь изменились. Проверьте запланированные публикации и повторите вход через VK ID.',
  VK_ID_REFRESH: 'Не удалось продлить доступ к VK. Откройте «Соцсети» и повторите вход через VK ID.'
};
export class VkIdError extends Error {
  constructor(readonly reason: keyof typeof vkIdErrors) { super(vkIdErrors[reason]); }
}
export type VkIdGrant = {
  clientId: string; redirectUri: string; deviceId: string;
  userId: string; refreshToken: string; expiresAt: number;
};
export type VkIdTokens = { accessToken: string; grant: VkIdGrant; scopes: string[] };
export type VkIdLogin = {
  clientId: string; redirectUri: string; verifier: string; binding: string;
  uploaderId?: string; video: boolean;
};

export function vkIdReturnUrl(): string {
  const base = new URL(config.publicBaseUrl);
  if (base.origin !== config.publicBaseUrl || (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname)))) {
    throw new VkIdError('VK_ID_EXCHANGE');
  }
  return base.origin + '/api/vk/oauth/callback';
}

export function vkIdAuthorize(login: VkIdLogin, state: string, community: boolean): string {
  const scopes = ['photos'];
  if (!login.uploaderId) scopes.push('wall');
  if (community) scopes.push('groups');
  if (login.video) scopes.push('video');
  const params = new URLSearchParams({
    response_type: 'code', client_id: login.clientId, redirect_uri: login.redirectUri, state,
    code_challenge: createHash('sha256').update(login.verifier).digest('base64url'),
    code_challenge_method: 'S256', scope: scopes.join(' ')
  });
  return VK_ID + '/authorize?' + params;
}

function validField(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/\s/.test(value);
}

async function requestTokens(params: URLSearchParams, secret: { code: string } | { refresh_token: string }): Promise<VkIdTokens> {
  // Same HTTPS transport as the built-in public web gateway. Only the socket
  // address changes. Undici retains the VK hostname for TLS and HTTP.
  const gateway = process.env.PUBLIKATOR_SEARCH_GATEWAY?.trim();
  if (gateway && (!isIPv4(gateway) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(gateway))) throw new VkIdError('VK_ID_NETWORK');
  const dispatcher = gateway ? new Agent({ connect: { lookup: ((_host: string, opts: any, cb: any) =>
    opts?.all ? cb(null, [{ address: gateway, family: 4 }]) : cb(null, gateway, 4)) as any } }) : undefined;
  try {
    const response = await fetch(VK_ID + '/oauth2/auth?' + params, {
      method: 'POST', body: new URLSearchParams(secret), redirect: 'error',
      signal: AbortSignal.timeout(15000), dispatcher
    } as RequestInit);
    const data = await response.json().catch(() => null) as Record<string, unknown> | null;
    const seconds = Number(data?.expires_in);
    if (!response.ok || !data || data.error || data.state !== params.get('state')
        || !validField(data.access_token) || !validField(data.refresh_token)
        || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 31536000
        || !/^[1-9]\d{0,18}$/.test(String(data.user_id))) {
      throw new VkIdError('VK_ID_EXCHANGE');
    }
    return {
      accessToken: data.access_token,
      scopes: typeof data.scope === 'string' ? data.scope.split(/[\s,]+/).filter(Boolean) : [],
      grant: {
        clientId: params.get('client_id')!, redirectUri: params.get('redirect_uri')!,
        deviceId: params.get('device_id')!, userId: String(data.user_id),
        expiresAt: Date.now() + seconds * 1000, refreshToken: data.refresh_token
      }
    };
  } catch (error) {
    if (error instanceof VkIdError) throw error;
    throw new VkIdError('VK_ID_NETWORK');
  } finally { await dispatcher?.destroy(); }
}

export function exchangeVkIdCode(login: VkIdLogin, code: unknown, deviceId: unknown, state: string) {
  if (!validField(code) || !validField(deviceId) || deviceId.length > 2048) throw new VkIdError('VK_ID_EXCHANGE');
  return requestTokens(new URLSearchParams({
    grant_type: 'authorization_code', client_id: login.clientId, redirect_uri: login.redirectUri,
    code_verifier: login.verifier, device_id: deviceId, state
  }), { code });
}

export async function renewVkId(grant: VkIdGrant): Promise<VkIdTokens> {
  if (grant.redirectUri !== vkIdReturnUrl() || !validField(grant.refreshToken) || !validField(grant.deviceId)) {
    throw new VkIdError('VK_ID_REFRESH');
  }
  const next = await requestTokens(new URLSearchParams({
    grant_type: 'refresh_token', client_id: grant.clientId, redirect_uri: grant.redirectUri,
    device_id: grant.deviceId, state: randomBytes(32).toString('base64url')
  }), { refresh_token: grant.refreshToken });
  if (next.grant.userId !== grant.userId) throw new VkIdError('VK_ID_OWNER');
  return next;
}
