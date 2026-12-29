// VK Mini Apps uses a different client, permission set and return page from VK ID Web.
const VK_BLANK = 'https://oauth.vk.com/blank.html';
export const vkMiniErrors = {
  VK_MINI_CONFIG: 'Для этого подключения нужен ID отдельного мини-приложения VK и защищённый адрес Публикатора.',
  VK_MINI_ID: 'Укажите числовой ID своего мини-приложения из кабинета разработчика VK. ID приложения VK ID Web для этого способа не подходит.',
  VK_MINI_RESPONSE: 'Скопируйте весь адрес из вкладки VK после согласия. Подходит только страница oauth.vk.com или oauth.vk.ru с одноразовым кодом.',
  VK_MINI_CANCELLED: 'VK не выдал согласие на доступ к фотографиям.',
  VK_MINI_STATE: 'Откройте новое окно VK из этой карточки. Ответ уже использован, просрочен или относится к другой попытке.',
  VK_MINI_KEY: 'Нужен защищённый ключ мини-приложения из его настроек. Сервисный ключ и ключ группы не подходят.',
  VK_MINI_CLIENT: 'VK отклонил данные приложения. Проверьте его номер, состояние и защищённый ключ.',
  VK_MINI_GRANT: 'VK не принял одноразовый код. Начните подключение заново и используйте свежий ответ.',
  VK_MINI_EXCHANGE: 'VK не подтвердил выдачу временного доступа к фотографиям для этого мини-приложения.',
  VK_MINI_NETWORK: 'Сервер не получил ответ при обмене кода VK. Повторите подключение позже.',
  VK_MINI_OWNER: 'VK не подтвердил владельца ключа загрузки для этой группы. Проверьте, под каким профилем выполнен вход.',
  VK_MINI_GROUP: 'Проверьте выбранное сообщество, его ключ и право публикации текста.',
  VK_MINI_CONFLICT: 'Карточка изменилась или в очереди есть незавершённая публикация. Проверьте очередь и откройте карточку заново.',
  VK_MINI_EXISTING: 'У этого сообщества уже есть доступ через VK ID или ключ с правом на видео. Временный доступ к фото его не заменит.',
  VK_MINI_PERMISSIONS: 'VK не подтвердил доступ к фотографиям при проверке account.getAppPermissions.',
  VK_MINI_PERMISSIONS_1051: 'VK отклонил проверку прав account.getAppPermissions для этого типа профиля (1051).',
  VK_MINI_USER: 'VK не подтвердил пользователя мини-приложения при проверке users.get.',
  VK_MINI_UPLOAD: 'VK не подтвердил возможность загрузить фото на стену этой группы при проверке photos.getWallUploadServer.',
  VK_MINI_EXPIRED: 'Срок доступа к фото истёк. Повторите подключение через мини-приложение.'
};

export class VkMiniError extends Error {
  constructor(readonly reason: keyof typeof vkMiniErrors) { super(vkMiniErrors[reason]); }
}

export type VkMiniGrant = { clientId: string; userId: string; expiresAt: number; ownerSelected?: true };

export function miniPhotoExpired(grant: unknown, now = Date.now()): boolean {
  const expiresAt = (grant as Partial<VkMiniGrant> | undefined)?.expiresAt;
  return typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now + 120000;
}

export function allowMiniSelection(): boolean {
  return !process.env.VK_MINI_APP_ID?.trim();
}

// When provisioned, the server pin always wins. A malformed pin also fails closed.
export function miniClientId(choice?: unknown): string | null {
  const pin = process.env.VK_MINI_APP_ID?.trim();
  if (pin && choice !== undefined && choice !== pin) return null;
  const id = pin || (typeof choice === 'string' ? choice : '');
  return id && /^[1-9]\d{0,14}$/.test(id) && id !== process.env.VK_ID_CLIENT_ID?.trim() ? id : null;
}

export function miniAuthorize(clientId: string, state: string): string {
  const query = new URLSearchParams({ client_id: clientId, display: 'page', redirect_uri: VK_BLANK,
    scope: 'photos', response_type: 'code', state, v: '5.199' });
  return 'https://oauth.vk.com/authorize?' + query;
}

// The VK blank page can return a fragment instead of a query. Never navigate to,
// fetch, persist or reflect the pasted address. A bearer token is not a code.
export function parseMiniResponse(input: unknown): { state: string; code: string } {
  const invalid = new VkMiniError('VK_MINI_RESPONSE');
  if (typeof input !== 'string' || input.length > 8192) throw invalid;
  const match = /^https:\/\/oauth\.vk\.(?:com|ru)\/blank\.html[?#]([^?#\s\\]+)$/.exec(input.trim());
  if (!match?.[1]) throw invalid;
  const params = new URLSearchParams(match[1]);
  for (const name of params.keys()) {
    if (!['code','state','error','error_reason','error_description'].includes(name)
      || params.getAll(name).length !== 1) throw invalid;
  }
  if (params.has('error')) throw new VkMiniError('VK_MINI_CANCELLED');
  const code = params.get('code'), state = params.get('state');
  if (params.size !== 2 || !state || !/^[\w-]{43}$/.test(state) || !code ||
      !/^[!-~]{1,2048}$/.test(code) || /^vk[12]\./i.test(code)) throw invalid;
  return { code, state };
}

export async function exchangeMiniCode(clientId: string, code: string, secret: unknown) {
  if (typeof secret !== 'string' || !/^[!-~]{8,256}$/.test(secret) || /^vk[12]\./i.test(secret)) {
    throw new VkMiniError('VK_MINI_KEY');
  }
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch('https://oauth.vk.com/access_token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, redirect_uri: VK_BLANK, code })
    });
  } catch { throw new VkMiniError('VK_MINI_NETWORK'); }
  const data = await response.json().catch(() => null);
  if (data?.error === 'invalid_client') throw new VkMiniError('VK_MINI_CLIENT');
  if (data?.error === 'invalid_grant') throw new VkMiniError('VK_MINI_GRANT');
  const userId = String(data?.user_id ?? '');
  const seconds = Number(data?.expires_in);
  const accessToken = data?.access_token;
  if (!response.ok || data?.error || typeof accessToken !== 'string' || !/^[!-~]{8,4096}$/.test(accessToken)
    || accessToken === code || accessToken === secret || !/^[1-9]\d{0,14}$/.test(userId)
    || !Number.isSafeInteger(seconds) || seconds <= 120 || seconds > 31536000) {
    throw new VkMiniError('VK_MINI_EXCHANGE');
  }
  return { accessToken, grant: { clientId, userId, expiresAt: started + seconds * 1000 } };
}
