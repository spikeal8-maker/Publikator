import { decryptJson, encryptJson } from './crypto.js';
import { db, id, nowIso, type Platform } from './db.js';
import { PLATFORM_CAPABILITIES } from './platforms/capabilities.js';
import {
  inspectSocialCredential,
  type CredentialInspectionResult
} from './platforms/credential-inspection.js';
import { normalizeVkCommunityId, resolveVkDestination, vkCall, vkDestinationKind } from './platforms/vk.js';
import { PlatformError } from './platforms/types.js';
import { VkMiniError, miniPhotoExpired, type VkMiniGrant } from './platforms/vk-mini.js';
import { renewVkId, VkIdError, type VkIdGrant, type VkIdTokens } from './platforms/vk-id.js';
import {
  buildCapabilityProfile,
  readCapabilityProfile,
  recordCapabilityCheckUnavailable,
  replaceSocialAccountCredentials,
  saveCapabilityProfile,
  type BuiltCapabilityProfile,
  type CapabilityBuildInput,
  type CapabilityProfileView,
  type PublicationFormat
} from './social-credential-capability.js';

const PLATFORMS = new Set<Platform>(['telegram', 'vk', 'max', 'instagram']);

type SocialAccountRow = {
  id: string;
  platform: Platform;
  name: string;
  credentials_encrypted: string;
  enabled: number;
  credential_version: number;
};

type SocialAccountView = {
  id: string;
  platform: Platform;
  name: string;
  enabled: boolean;
  credentialVersion: number;
};

export type SocialCredentialResult = {
  account: SocialAccountView;
  capabilityProfile: CapabilityProfileView;
};

type CredentialInspector = typeof inspectSocialCredential;

let credentialInspector: CredentialInspector = inspectSocialCredential;

export class SocialCredentialRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SocialCredentialRequestError';
  }
}

export class SocialCredentialVersionConflictError extends Error {
  constructor() {
    super('Подключение изменилось во время проверки. Повторите проверку текущего ключа.');
    this.name = 'SocialCredentialVersionConflictError';
  }
}

export class SocialAccountNotFoundError extends Error {
  constructor(accountId: string) {
    super(`Social account not found: ${accountId}`);
    this.name = 'SocialAccountNotFoundError';
  }
}

export function setSocialCredentialInspectorForTests(inspector: CredentialInspector | null): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Credential inspector override is test-only');
  }
  credentialInspector = inspector ?? inspectSocialCredential;
}

function requestError(message: string): never {
  throw new SocialCredentialRequestError(message);
}

function nonEmptyString(
  source: Record<string, unknown>,
  key: string,
  label = key
): string {
  const value = typeof source[key] === 'string' ? source[key].trim() : '';
  if (!value) requestError(`Не заполнено обязательное поле ${label}`);
  return value;
}

function normalizeVkCommunityReference(value: unknown): string {
  let raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!raw) requestError('VK: не указан groupId');

  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      raw = url.pathname.split('/').filter(Boolean)[0] || '';
    } catch {
      requestError('VK: некорректная ссылка сообщества');
    }
  }

  raw = raw.replace(/^@/, '');
  if (!raw || !/^(?:-?\d+|(?:club|public|event)\d+|[A-Za-z0-9_.-]+)$/i.test(raw)) {
    requestError('VK: некорректный groupId');
  }
  return raw;
}

function normalizeVkUserReference(value: unknown): string {
  let raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';

  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      raw = url.pathname.split('/').filter(Boolean)[0] || '';
    } catch {
      requestError('VK: некорректная ссылка личной страницы');
    }
  }

  raw = raw.replace(/^@/, '').replace(/^id/i, '').replace(/^\+/, '');
  if (!/^\d+$/.test(raw) || BigInt(raw) <= 0n) {
    requestError('VK: userId должен быть положительным числом');
  }
  return BigInt(raw).toString();
}

function normalizeCredentials(platform: Platform, raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    requestError('credentials должен быть объектом');
  }
  const supplied = raw as Record<string, unknown>;

  if (platform === 'telegram') {
    return {
      botToken: nonEmptyString(supplied, 'botToken', 'botToken'),
      chatId: nonEmptyString(supplied, 'chatId', 'chatId')
    };
  }

  if (platform === 'max') {
    return {
      accessToken: nonEmptyString(supplied, 'accessToken', 'accessToken'),
      chatId: nonEmptyString(supplied, 'chatId', 'chatId')
    };
  }

  if (platform === 'instagram') {
    return {
      accessToken: nonEmptyString(supplied, 'accessToken', 'accessToken'),
      igUserId: nonEmptyString(supplied, 'igUserId', 'igUserId'),
      graphVersion: nonEmptyString(supplied, 'graphVersion', 'graphVersion')
    };
  }

  const accessToken = nonEmptyString(supplied, 'accessToken', 'accessToken');
  const apiVersion = typeof supplied.apiVersion === 'string' && supplied.apiVersion.trim()
    ? supplied.apiVersion.trim()
    : '5.199';

  let destinationKind: 'PERSONAL' | 'COMMUNITY';
  try {
    destinationKind = vkDestinationKind(supplied);
  } catch (error) {
    requestError(error instanceof Error ? error.message : String(error));
  }

  if (destinationKind === 'COMMUNITY') {
    if (supplied.uploadAccessToken !== undefined && typeof supplied.uploadAccessToken !== 'string') {
      requestError('VK: uploadAccessToken должен быть строкой');
    }
    const uploadAccessToken = typeof supplied.uploadAccessToken === 'string'
      ? supplied.uploadAccessToken.trim()
      : '';
    return {
      accessToken,
      apiVersion,
      destinationKind,
      groupId: normalizeVkCommunityReference(supplied.groupId),
      ...(uploadAccessToken ? { uploadAccessToken } : {})
    };
  }

  const userId = normalizeVkUserReference(supplied.userId);
  return {
    accessToken,
    apiVersion,
    destinationKind,
    ...(userId ? { userId } : {})
  };
}

export function normalizeSocialCredentialInput(
  platform: Platform,
  raw: unknown,
  options: { requireExplicitPersonalDestination?: boolean } = {}
): Record<string, unknown> {
  const normalized = normalizeCredentials(platform, raw);
  if (platform === 'vk' && options.requireExplicitPersonalDestination
    && normalized.destinationKind === 'PERSONAL' && !normalized.userId) {
    requestError('VK: для замены подключения PERSONAL требуется userId выбранной страницы');
  }
  return normalized;
}

function normalizePlatform(value: unknown): Platform {
  const platform = typeof value === 'string' ? value.trim().toLowerCase() as Platform : '' as Platform;
  if (!PLATFORMS.has(platform)) requestError('Неизвестная площадка');
  return platform;
}

function adapterCapability(platform: Platform): Partial<Record<PublicationFormat, boolean>> {
  const capability = PLATFORM_CAPABILITIES[platform];
  return {
    TEXT: capability.supportsTextOnly,
    IMAGE: capability.supportsImage,
    CAROUSEL: capability.supportsCarousel,
    VIDEO: capability.supportsVideo,
    SHORT: capability.supportsShortVideo,
    STORY: capability.supportsStories
  };
}

function profileInput(
  platform: Platform,
  inspection: CredentialInspectionResult
): CapabilityBuildInput {
  return {
    inspectionCompleted: true,
    providerType: inspection.credential.providerType,
    credential: inspection.credential,
    destination: inspection.destination,
    methods: inspection.methods,
    publicationEvidence: inspection.publicationEvidence,
    runtimePrerequisites: inspection.runtimePrerequisiteEvidence,
    remediation: inspection.remediation,
    warnings: inspection.warnings,
    adapterCapability: {
      ...adapterCapability(platform),
      // This adapter publishes photo stories only with the community's own credential.
      ...(platform === 'vk' && (inspection.credential.providerType !== 'GROUP' || inspection.destination?.kind !== 'COMMUNITY')
        ? { STORY: false } : {})
    }
  };
}

function checkFailureMetadata(
  built: BuiltCapabilityProfile,
  inspection: CredentialInspectionResult
): { code: string | null; message: string | null } {
  // VK error 5 alone is ambiguous. Restriction by another IP is a diagnostic
  // classification only when the structured failed method also confirms it;
  // never mark the credential INVALID or grant publication rights from text.
  if (inspection.platform === 'vk' && inspection.methods.some((item) =>
    item.machineCode === 'VK_5'
    && /\b(?:another|other) ip address\b|привязан к другому ip/i.test(item.reason)
  )) {
    return {
      code: 'IP_RESTRICTED',
      message: 'VK: ключ привязан к другому IP-адресу. Он сохранён, но публикация не подтверждена.'
    };
  }
  if (built.accessLevel === 'UNAVAILABLE') {
    const unavailable = inspection.methods.find((item) => item.state === 'UNAVAILABLE');
    return {
      code: unavailable?.machineCode || 'INSPECTION_UNAVAILABLE',
      message: unavailable?.reason || 'Provider inspection is temporarily unavailable.'
    };
  }
  if (built.accessLevel === 'INVALID') {
    const denied = inspection.methods.find((item) => item.state === 'DENIED');
    return {
      code: denied?.machineCode || 'CREDENTIAL_INVALID',
      message: denied?.reason || 'Provider rejected the credential.'
    };
  }
  return { code: null, message: null };
}

function hasReadyImplementedFormat(
  platform: Platform,
  profile: CapabilityProfileView
): boolean {
  if (!profile.profileCurrent || !profile.semantic) return false;
  const implemented = adapterCapability(platform);
  return Object.entries(profile.semantic.publicationReadiness).some(([format, readiness]) => (
    implemented[format as PublicationFormat] === true && readiness.state === 'READY'
  ));
}

/**
 * Runtime VK flags are a *server-derived projection* of CRED-01B inspection,
 * never browser-provided evidence. Legacy VK publisher accepts these flags.
 */
function verifiedPublisherCredentials(
  platform: Platform,
  raw: Record<string, unknown>,
  inspection: CredentialInspectionResult,
  profile: BuiltCapabilityProfile
): Record<string, unknown> {
  if (platform !== 'vk') return raw;
  const destination = inspection.destination;
  const common = { ...raw };
  // Only a fresh, positive check may opt a community into photo stories.
  // Omit this optional flag on legacy/non-story credentials and on revocation.
  delete common.storyPublishReady;
  if (inspection.credential.validity !== 'CONFIRMED'
    || !destination || destination.resolutionState !== 'CONFIRMED' || !destination.id) {
    return { ...common, authKind: 'PENDING' };
  }
  if (inspection.credential.providerType === 'GROUP' && destination.kind === 'COMMUNITY') {
    const textReady = profile.semantic.publicationReadiness.TEXT.state === 'READY';
    const photosReady = profile.semantic.publicationReadiness.IMAGE.state === 'READY'
      && profile.semantic.publicationReadiness.CAROUSEL.state === 'READY'
      && Boolean(inspection.verifiedVkUploadUserId) && Boolean(raw.uploadAccessToken);
    const videoReady = profile.semantic.publicationReadiness.VIDEO.state === 'READY' && Boolean(inspection.verifiedVkVideoUploadUserId) && Boolean(raw.uploadAccessToken);
    return {
      ...common,
      videoPublishReady: videoReady,
      videoUploadUserId: videoReady ? inspection.verifiedVkVideoUploadUserId : null,
      videoSetupError: videoReady ? null : (inspection.publicationEvidence.VIDEO?.reason || 'Добавьте USER ключ с правом video'),
      destinationKind: 'COMMUNITY',
      groupId: destination.id,
      destinationName: destination.name || null,
      authKind: 'COMMUNITY',
      tokenGroupId: destination.id,
      textPublishReady: textReady,
      ...(profile.semantic.publicationReadiness.STORY.state === 'READY' ? { storyPublishReady: true } : {}),
      photoPublishReady: photosReady,
      uploadUserId: photosReady ? inspection.verifiedVkUploadUserId : null,
      photoSetupError: photosReady ? null : (inspection.publicationEvidence.IMAGE?.reason || 'Подтвердите USER ключ загрузки фотографий')
    };
  }
  if (inspection.credential.providerType === 'USER'
    && (destination.kind === 'COMMUNITY' || destination.kind === 'PERSONAL')) {
    return {
      ...common,
      authKind: 'USER',
      destinationKind: destination.kind,
      destinationName: destination.name || null,
      ...(destination.kind === 'COMMUNITY'
        ? { groupId: destination.id }
        : { userId: destination.id })
    };
  }
  return { ...common, authKind: 'PENDING' };
}

/**
 * External APIs may echo the submitted token as an unlabelled substring of an
 * error, warning, or identity field. CapabilityProfile is persisted and also
 * returned by the ordinary GET /api/accounts endpoint, so HTTP redaction is
 * insufficient: remove known submitted secret values before profile creation.
 */
function redactInspectionSecrets(
  inspection: CredentialInspectionResult,
  credentials: Record<string, unknown>
): CredentialInspectionResult {
  const grant = credentials.vkIdGrant as VkIdGrant | undefined;
  const secrets = [...new Set(
    ['botToken', 'accessToken', 'uploadAccessToken', 'refreshToken', 'clientSecret', 'apiKey']
      .map((key) => credentials[key]).concat([grant?.refreshToken, grant?.deviceId])
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
  )];
  const fragments = [...new Set(secrets.flatMap((secret) => {
    try { return [secret, encodeURIComponent(secret)]; }
    catch { return [secret]; }
  }))].sort((left, right) => right.length - left.length);
  if (fragments.length === 0) return inspection;
  const redact = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return fragments.reduce((safe, fragment) => safe.replaceAll(fragment, '[REDACTED]'), value);
    }
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
    }
    return value;
  };
  return redact(inspection) as CredentialInspectionResult;
}

function persistVerifiedCredentials(accountId: string, before: SocialAccountRow,
  credentials: Record<string, unknown>, previousProfile: CapabilityProfileView): void {
  const existing = decryptJson<Record<string, unknown>>(before.credentials_encrypted);
  if (JSON.stringify(existing) === JSON.stringify(credentials)) return;
  if (existing.authKind === 'PENDING'
    || (previousProfile.profileCurrent && previousProfile.accessLevel !== 'UNCHECKED')) {
    // A separate activation/recheck that resolves PENDING is a new credential
    // semantics version. Do not silently grant privileges to the prior version.
    replaceSocialAccountCredentials(accountId, encryptJson(credentials));
    return;
  }
  // The account was already UNCHECKED (initial save or explicit replacement).
  // Complete the same logical mutation without a second credential_version bump.
  const updated = db.prepare(`UPDATE social_accounts SET credentials_encrypted=?,updated_at=?
    WHERE id=? AND credential_version=? AND credentials_encrypted=?`)
    .run(encryptJson(credentials), nowIso(), accountId, before.credential_version, before.credentials_encrypted);
  if (updated.changes !== 1) throw new SocialCredentialVersionConflictError();
}

export function isVerifiedAccountPublishReady(accountId: string): boolean {
  const row = accountRow(accountId);
  return hasReadyImplementedFormat(row.platform, readCapabilityProfile(accountId));
}

function accountRow(accountId: string): SocialAccountRow {
  const row = db.prepare(`SELECT id,platform,name,credentials_encrypted,enabled,credential_version
    FROM social_accounts WHERE id=?`).get(accountId) as SocialAccountRow | undefined;
  if (!row) throw new SocialAccountNotFoundError(accountId);
  return row;
}

function requireSameCredentialVersion(accountId: string, expected: SocialAccountRow): void {
  const current = accountRow(accountId);
  if (
    current.credential_version !== expected.credential_version
    || current.credentials_encrypted !== expected.credentials_encrypted
  ) {
    throw new SocialCredentialVersionConflictError();
  }
}

function accountView(row: SocialAccountRow): SocialAccountView {
  return {
    id: row.id,
    platform: row.platform,
    name: row.name,
    enabled: row.enabled === 1,
    credentialVersion: row.credential_version
  };
}

function persistNewAccountEnabled(accountId: string, enabled: boolean): void {
  const now = nowIso();
  db.transaction(() => {
    db.prepare('UPDATE social_accounts SET enabled=?,updated_at=? WHERE id=?')
      .run(enabled ? 1 : 0, now, accountId);
    if (enabled) {
      db.prepare(`INSERT OR IGNORE INTO project_default_targets (project_id,account_id,created_at)
        SELECT id,?,? FROM projects WHERE default_targets_explicit=0`)
        .run(accountId, now);
    }
  })();
}

function successfulSemanticProfile(profile: CapabilityProfileView): boolean {
  return profile.profileCurrent
    && profile.semantic !== null
    && profile.lastSuccessfulCheckedAt !== null
    && !['INVALID', 'UNAVAILABLE', 'UNCHECKED'].includes(profile.accessLevel);
}

/**
 * Legacy "save for later" is allowed only as an explicitly disabled VK
 * connection. User-supplied PENDING is an intent, never publication evidence.
 */
export function saveUncheckedVkAccount(input: {
  name: unknown;
  credentials: unknown;
}): SocialCredentialResult {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) requestError('Нужно непустое name');
  const normalized = normalizeCredentials('vk', input.credentials);
  const accountId = id('acc');
  const now = nowIso();
  db.prepare(`INSERT INTO social_accounts
    (id,platform,name,credentials_encrypted,enabled,credential_version,created_at,updated_at)
    VALUES (?,'vk',?,?,0,1,?,?)`).run(accountId, name,
    encryptJson({ ...normalized, authKind: 'PENDING' }), now, now);
  return { account: accountView(accountRow(accountId)), capabilityProfile: readCapabilityProfile(accountId) };
}

export async function saveAndCheckSocialAccount(input: {
  platform: unknown;
  name: unknown;
  credentials: unknown;
}): Promise<SocialCredentialResult> {
  const platform = normalizePlatform(input.platform);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) requestError('Нужно непустое name');
  const credentials = normalizeCredentials(platform, input.credentials);

  const accountId = id('acc');
  const now = nowIso();
  const encrypted = encryptJson(credentials);

  db.transaction(() => {
    db.prepare(`INSERT INTO social_accounts
      (id,platform,name,credentials_encrypted,enabled,credential_version,created_at,updated_at)
      VALUES (?,?,?,?,0,1,?,?)`)
      .run(accountId, platform, name, encrypted, now, now);
  })();

  const inserted = accountRow(accountId);
  const inspection = redactInspectionSecrets(await credentialInspector(platform, credentials), credentials);
  requireSameCredentialVersion(accountId, inserted);
  const inputForProfile = profileInput(platform, inspection);
  const built = buildCapabilityProfile(inputForProfile);
  const metadata = checkFailureMetadata(built, inspection);
  persistVerifiedCredentials(accountId, inserted,
    verifiedPublisherCredentials(platform, credentials, inspection, built),
    readCapabilityProfile(accountId));
  const capabilityProfile = saveCapabilityProfile(accountId, {
    ...inputForProfile,
    lastCheckCode: metadata.code,
    lastCheckMessage: metadata.message
  });

  const enabled = hasReadyImplementedFormat(platform, capabilityProfile);
  persistNewAccountEnabled(accountId, enabled);

  return {
    account: accountView(accountRow(accountId)),
    capabilityProfile
  };
}

/**
 * Explicit user action for previously saved VK keys. Recheck uses the stored
 * secret and has no public POST; only a server-proven READY format may enable.
 */
export async function activatePendingVkAccount(accountId: string): Promise<SocialCredentialResult> {
  const before = accountRow(accountId);
  if (before.platform !== 'vk') requestError('Нужен сохранённый ключ VK');
  const current = decryptJson<Record<string, unknown>>(before.credentials_encrypted);
  if (current.authKind !== 'PENDING') requestError('Ключ уже проверен; воспользуйтесь повторной проверкой');
  const checked = await recheckSocialAccount(accountId);
  if (!hasReadyImplementedFormat('vk', checked.capabilityProfile)) {
    if (checked.capabilityProfile.lastCheckCode === 'IP_RESTRICTED') {
      requestError('VK: ключ привязан к другому IP-адресу. Ключ сохранён, публикация отключена. Проверьте разрешённый IP в настройках ключа VK.');
    }
    requestError('VK: ключ сохранён, но права публикации не подтверждены. Откройте диагностику и исправьте ограничения.');
  }
  const observed = accountRow(accountId);
  if (checked.account.credentialVersion !== observed.credential_version) {
    throw new SocialCredentialVersionConflictError();
  }
  const credentials = decryptJson<Record<string, unknown>>(observed.credentials_encrypted);
  if (credentials.authKind !== 'USER' && credentials.authKind !== 'COMMUNITY') {
    requestError('VK: тип ключа не подтверждён сервером');
  }
  db.transaction(() => {
    db.prepare('UPDATE social_accounts SET enabled=1,updated_at=? WHERE id=?')
      .run(nowIso(), accountId);
    // Explicit USER activation grants the operator's existing legacy default.
    if (credentials.authKind === 'USER') {
      db.prepare(`INSERT OR IGNORE INTO project_default_targets (project_id,account_id,created_at)
        SELECT id,?,? FROM projects WHERE default_targets_explicit=0`)
        .run(accountId, nowIso());
    }
  })();
  return { account: accountView(accountRow(accountId)), capabilityProfile: readCapabilityProfile(accountId) };
}

function requireNoPendingPublications(before: SocialAccountRow): void {
  // Account credentials are read at publish time, so replacing a destination
  // while an approved/retryable intent exists would redirect that intent.
  // Check in the same SQLite transaction as the credential version change.
  const pending = db.prepare(`SELECT 1 FROM post_targets t JOIN posts p ON p.id=t.post_id
    WHERE t.account_id=? AND t.enabled=1 AND t.state <> 'PUBLISHED'
      AND p.ready_revision_id IS NOT NULL
      AND p.status IN ('READY','QUEUED','PUBLISHING','PARTIAL','FAILED') LIMIT 1`)
    .get(before.id);
  if (pending) requestError(before.platform === 'max' ? 'MAX: для смены чата сначала завершите готовые и незавершённые публикации этого подключения. Можно добавить новый чат.' : 'VK: для изменения ключа сначала завершите готовые и незавершённые публикации этого подключения.');
}

/** OAuth renewal or operator-controlled replacement. Never retain prior READY. */
export async function replaceAndCheckSocialAccount(input: {
  accountId: string;
  name: string;
  credentials: Record<string, unknown>;
  activateIfReady?: boolean;
  expectedCredentialVersion?: number;
  protectPendingPublications?: boolean;
}): Promise<SocialCredentialResult> {
  const before = accountRow(input.accountId);
  if (input.expectedCredentialVersion !== undefined && input.expectedCredentialVersion !== before.credential_version) {
    throw new SocialCredentialVersionConflictError();
  }
  const name = String(input.name ?? '').trim();
  if (!name) requestError('Нужно непустое name');
  const normalized = normalizeCredentials(before.platform, input.credentials);
  db.transaction(() => {
    requireSameCredentialVersion(input.accountId, before);
    if (input.protectPendingPublications) {
      requireNoPendingPublications(before);
    }
    replaceSocialAccountCredentials(input.accountId, encryptJson(normalized));
    db.prepare('UPDATE social_accounts SET name=?,enabled=0,updated_at=? WHERE id=?')
      .run(name, nowIso(), input.accountId);
  })();
  const checked = await recheckSocialAccount(input.accountId);
  if (input.activateIfReady && hasReadyImplementedFormat(before.platform, checked.capabilityProfile)) {
    db.prepare('UPDATE social_accounts SET enabled=1,updated_at=? WHERE id=?')
      .run(nowIso(), input.accountId);
  }
  return { account: accountView(accountRow(input.accountId)), capabilityProfile: readCapabilityProfile(input.accountId) };
}

export async function recheckSocialAccount(accountId: string): Promise<SocialCredentialResult> {
  const original = accountRow(accountId);
  if (original.platform === 'vk') {
    const current = decryptJson<Record<string, unknown>>(original.credentials_encrypted);
    if (needsVkIdRefresh(current)) {
      await refreshVkIdAccount(accountId, original.credentials_encrypted);
      return { account: accountView(accountRow(accountId)), capabilityProfile: readCapabilityProfile(accountId) };
    }
  }
  const before = original;
  const previousProfile = readCapabilityProfile(accountId);
  const credentials = decryptJson<Record<string, unknown>>(before.credentials_encrypted);
  const inspection = redactInspectionSecrets(await credentialInspector(before.platform, credentials), credentials);
  requireSameCredentialVersion(accountId, before);
  const inputForProfile = profileInput(before.platform, inspection);
  const built = buildCapabilityProfile(inputForProfile);
  const metadata = checkFailureMetadata(built, inspection);

  // A transient provider failure never destroys previously confirmed semantics.
  if (!(built.accessLevel === 'UNAVAILABLE' && successfulSemanticProfile(previousProfile))) {
    persistVerifiedCredentials(accountId, before,
      verifiedPublisherCredentials(before.platform, credentials, inspection, built), previousProfile);
  }

  let capabilityProfile: CapabilityProfileView;
  if (built.accessLevel === 'UNAVAILABLE' && successfulSemanticProfile(previousProfile)) {
    const preserved = recordCapabilityCheckUnavailable(
      accountId,
      metadata.code,
      metadata.message
    );
    capabilityProfile = preserved
      ? readCapabilityProfile(accountId)
      : saveCapabilityProfile(accountId, {
        ...inputForProfile,
        lastCheckCode: metadata.code,
        lastCheckMessage: metadata.message
      });
  } else {
    capabilityProfile = saveCapabilityProfile(accountId, {
      ...inputForProfile,
      lastCheckCode: metadata.code,
      lastCheckMessage: metadata.message
    });
  }

  if (built.accessLevel === 'INVALID') {
    db.prepare('UPDATE social_accounts SET enabled=0,updated_at=? WHERE id=?')
      .run(nowIso(), accountId);
  }

  return {
    account: accountView(accountRow(accountId)),
    capabilityProfile
  };
}

/** Reuse a server-stored MAX bot key; each chat has independent authorization. */
export async function configureMaxDestination(input: {
  accountId: string; name: unknown; chatId: unknown; mode: unknown; expectedCredentialVersion: unknown;
}): Promise<SocialCredentialResult> {
  const before = accountRow(input.accountId);
  if (before.platform !== 'max') requestError('Эта операция доступна только для MAX.');
  if (!Number.isSafeInteger(input.expectedCredentialVersion)
    || input.expectedCredentialVersion !== before.credential_version) {
    throw new SocialCredentialVersionConflictError();
  }
  const chatId = typeof input.chatId === 'string' ? input.chatId.trim() : '';
  if (!/^-?\d{1,19}$/.test(chatId) || BigInt(chatId) === 0n
    || BigInt(chatId) < -(1n << 63n) || BigInt(chatId) > (1n << 63n) - 1n) {
    requestError('Укажите числовой chat_id MAX, сохранив знак минус.');
  }
  if (input.mode !== 'replace' && input.mode !== 'add') requestError('Укажите действие replace или add.');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) requestError('Нужно непустое name');
  const stored = decryptJson<Record<string, unknown>>(before.credentials_encrypted);
  const credentials = { accessToken: stored.accessToken, chatId };
  if (input.mode === 'add') {
    return saveAndCheckSocialAccount({ platform: 'max', name, credentials });
  }
  return replaceAndCheckSocialAccount({
    accountId: input.accountId, name, credentials, activateIfReady: true,
    expectedCredentialVersion: before.credential_version, protectPendingPublications: true
  });
}

/** Add/replace only the uploader key, retaining the encrypted GROUP key and destination. */
export async function configureVkUploadCredential(input: {accountId: string; uploadAccessToken: unknown; expectedCredentialVersion: unknown}): Promise<SocialCredentialResult> {
  const before = accountRow(input.accountId);
  if (before.platform !== 'vk') requestError('Эта операция доступна только для VK.');
  if (!Number.isSafeInteger(input.expectedCredentialVersion) || input.expectedCredentialVersion !== before.credential_version) throw new SocialCredentialVersionConflictError();
  const stored = decryptJson<Record<string, unknown>>(before.credentials_encrypted);
  if (stored.authKind !== 'COMMUNITY') requestError('Нужно сохранённое подключение сообщества VK.');
  const uploadAccessToken = typeof input.uploadAccessToken === 'string' ? input.uploadAccessToken.trim() : '';
  if (!uploadAccessToken) requestError('Введите пользовательский ключ VK.');
  return replaceAndCheckSocialAccount({ accountId: before.id, name: before.name, credentials: {...stored, uploadAccessToken},
    expectedCredentialVersion: before.credential_version, activateIfReady: before.enabled === 1, protectPendingPublications: true });
}


/** Apply a clock gate without changing the fingerprint of the last real inspection.
 * Only the service layer can see the encrypted secondary credential. */
export function expiredMiniPhotos(view: CapabilityProfileView): boolean {
  if (!view.semantic?.methods.some(m => m.machineCode === 'VK_MINI_UPLOAD_CONFIRMED')) return false;
  try {
    const row = accountRow(view.accountId);
    return row.credential_version !== view.credentialVersion ||
      miniPhotoExpired(decryptJson<Record<string, unknown>>(row.credentials_encrypted).vkMiniGrant);
  } catch { return true; }
}

/** The mini-app can only provide photos for the selected, versioned GROUP. */
export type VkMiniTarget = { accountId: string; groupId: string; expectedCredentialVersion: number };

export function checkMiniTarget(input: VkMiniTarget, userId?: string): void {
  const row = accountRow(input.accountId);
  if (row.platform !== 'vk' || row.credential_version !== input.expectedCredentialVersion) {
    throw new VkMiniError('VK_MINI_CONFLICT');
  }
  const stored = decryptJson<Record<string, unknown>>(row.credentials_encrypted);
  if (stored.authKind !== 'COMMUNITY' || String(stored.groupId) !== input.groupId) throw new VkMiniError('VK_MINI_GROUP');
  const previous = stored.vkMiniGrant as VkMiniGrant | undefined;
  if (stored.vkIdGrant || stored.videoPublishReady || (stored.photoPublishReady && !previous)) {
    throw new VkMiniError('VK_MINI_EXISTING');
  }
  if (userId && ((stored.uploadUserId && stored.uploadUserId !== userId) || (previous && previous.userId !== userId))) {
    throw new VkMiniError('VK_MINI_OWNER');
  }
  requireNoPendingPublications(row);
}

/** Inspect the combined roles before changing a working community connection. */
export async function attachVkOauthUploader(input: {
  accountId: string; expectedCredentialVersion: number; groupId: string; userId: string; uploadAccessToken: string;
  miniGrant?: VkMiniGrant;
}): Promise<{ videoReady: boolean }> {
  if (input.miniGrant) checkMiniTarget(input, input.userId);
  const before = accountRow(input.accountId);
  if (before.platform !== 'vk' || before.credential_version !== input.expectedCredentialVersion) {
    throw new SocialCredentialVersionConflictError();
  }
  const stored = decryptJson<Record<string, unknown>>(before.credentials_encrypted);
  if (stored.authKind !== 'COMMUNITY' || String(stored.groupId) !== input.groupId || !input.userId) {
    requestError('VK: не удалось подтвердить подключение сообщества.');
  }
  const candidate = normalizeCredentials('vk', { ...stored, uploadAccessToken: input.uploadAccessToken });
  if (input.miniGrant) candidate.vkMiniGrant = input.miniGrant;
  const inspected = redactInspectionSecrets(await credentialInspector('vk', candidate), candidate);
  const profile = profileInput('vk', inspected);
  const built = buildCapabilityProfile(profile);
  const checked = verifiedPublisherCredentials('vk', candidate, inspected, built);
  if (input.miniGrant) {
    if (!checked.textPublishReady || checked.groupId !== input.groupId) throw new VkMiniError('VK_MINI_GROUP');
    if (!checked.photoPublishReady) {
      const failed = inspected.methods.find(m => ['account.getAppPermissions','users.get','photos.getWallUploadServer'].includes(m.method)
        && (m.state === 'DENIED' || m.state === 'UNAVAILABLE'));
      if (failed?.method === 'account.getAppPermissions') {
        throw new VkMiniError(failed.machineCode === 'VK_1051' ? 'VK_MINI_PERMISSIONS_1051' : 'VK_MINI_PERMISSIONS');
      }
      if (failed?.machineCode === 'VK_MINI_OWNER') throw new VkMiniError('VK_MINI_OWNER');
      if (failed?.method === 'users.get') throw new VkMiniError('VK_MINI_USER');
      throw new VkMiniError('VK_MINI_UPLOAD');
    }
    if (checked.uploadUserId !== input.userId || input.miniGrant.userId !== input.userId) throw new VkMiniError('VK_MINI_OWNER');
    if (miniPhotoExpired(input.miniGrant)) throw new VkMiniError('VK_MINI_EXPIRED');
  }
  if (checked.authKind !== 'COMMUNITY' || checked.groupId !== input.groupId ||
      !checked.textPublishReady || !checked.photoPublishReady || checked.uploadUserId !== input.userId ||
      (checked.videoPublishReady && checked.videoUploadUserId !== input.userId) ||
      (stored.videoPublishReady && !checked.videoPublishReady)) {
    requestError('VK: не удалось подтвердить права на загрузку. Подключение сохранено без изменений.');
  }
  const metadata = checkFailureMetadata(built, inspected);
  db.transaction(() => {
    requireSameCredentialVersion(before.id, before);
    requireNoPendingPublications(before);
    replaceSocialAccountCredentials(before.id, encryptJson(checked));
    saveCapabilityProfile(before.id, {
      ...profile, lastCheckCode: metadata.code, lastCheckMessage: metadata.message
    });
  }).immediate();
  return { videoReady: checked.videoPublishReady === true };
}

/** This metadata is internal and never accepted by normalizeCredentials from the HTTP API. */
export function vkIdAccountVersions(): string {
  return JSON.stringify(db.prepare("SELECT id,credential_version,enabled FROM social_accounts WHERE platform='vk' ORDER BY id").all());
}

export function checkVkIdUploader(accountId: string, groupId: string): void {
  const row = accountRow(accountId);
  const raw = decryptJson<Record<string, unknown>>(row.credentials_encrypted);
  if (row.platform !== 'vk' || raw.authKind !== 'COMMUNITY' || String(raw.groupId) !== groupId) {
    throw new VkIdError('VK_ID_OWNER');
  }
}

type VkIdWall = { destinationKind: 'PERSONAL' | 'COMMUNITY'; groupId?: string; name: string };
type VkIdWrite = { tokens: VkIdTokens; wall: VkIdWall; uploaderId?: string; versions?: string; renewal?: SocialAccountRow };

async function readVkIdAccess(method: 'groups.getById' | 'account.getAppPermissions', accessToken: string, fields: Record<string, string> = {}) {
  try {
    return await vkCall(method, { access_token: accessToken, v: '5.199', ...fields });
  } catch (error) {
    if (error instanceof PlatformError) {
      if (Number(error.code) === 1051) throw new VkIdError('VK_ID_API_PROFILE');
      if (error.retryable) throw new VkIdError('VK_ID_API_NETWORK');
    }
    throw new VkIdError(method === 'groups.getById' ? 'VK_ID_GROUP_ACCESS' : 'VK_ID_PERMISSIONS');
  }
}

// VK ID may list identity scopes only. Consult the VK API permission mask for
// this exact USER token. A positive bit still needs the owner and wall probes.
async function verifyVkIdPhotoPermission(tokens: VkIdTokens): Promise<void> {
  if (!tokens.scopes.length || tokens.scopes.includes('photos')) return;
  const mask: unknown = await readVkIdAccess('account.getAppPermissions', tokens.accessToken);
  if (typeof mask !== 'number' || !Number.isSafeInteger(mask) || mask < 0 || mask > 0x7fffffff) {
    throw new VkIdError('VK_ID_PERMISSIONS');
  }
  const VK_API_5_199_PHOTOS = 4;
  if (!(mask & VK_API_5_199_PHOTOS)) throw new VkIdError('VK_ID_PHOTOS_SCOPE');
}

function vkIdPhotoFailure(inspection: CredentialInspectionResult): VkIdError {
  const failed = inspection.methods.filter(m => ['account.getAppPermissions', 'users.get', 'photos.getWallUploadServer'].includes(m.method)
    && (m.state === 'DENIED' || m.state === 'UNAVAILABLE'));
  if (failed.some(m => m.machineCode === 'VK_1051')) return new VkIdError('VK_ID_API_PROFILE');
  if (failed.some(m => m.state === 'UNAVAILABLE')) return new VkIdError('VK_ID_API_NETWORK');
  if (failed.some(m => m.method === 'account.getAppPermissions')) return new VkIdError('VK_ID_PERMISSIONS');
  if (failed.some(m => m.method === 'photos.getWallUploadServer' &&
      (m.machineCode === 'VK_15' || m.machineCode === 'VK_7'))) return new VkIdError('VK_ID_UPLOAD_DENIED');
  return new VkIdError('VK_ID_PHOTOS');
}

async function resolveManagedGroup(groupId: string, accessToken: string): Promise<string> {
  const ref = normalizeVkCommunityReference(groupId);
  const numeric = /^(?:-?|club|public|event)\d+$/i.test(ref);
  const requested = numeric ? normalizeVkCommunityId(ref) : ref;
  const data = await readVkIdAccess('groups.getById', accessToken, { group_id: requested, fields: 'screen_name' });
  const group = Array.isArray(data) ? data[0] : data?.groups?.[0] ?? data?.items?.[0];
  if (!group?.id || (numeric ? String(group.id) !== requested : String(group.screen_name).toLowerCase() !== requested.toLowerCase())
      || !(group.admin_level != null ? Number(group.admin_level) >= 2 : group.is_admin === 1 || group.is_admin === true)) {
    throw new VkIdError('VK_ID_OWNER');
  }
  return normalizeVkCommunityId(group.id);
}

// Both the callback and token rotation re-inspect the exact wall before committing.
// An existing GROUP retains its identity, credentials, name, activation and projects.
export async function saveVkIdAccess(input: VkIdWrite): Promise<{ credentials: Record<string, unknown>; video: boolean; uploader: boolean }> {
  const { tokens, wall, uploaderId, renewal } = input;
  const { grant, accessToken, scopes } = tokens;
  const community = wall.destinationKind === 'COMMUNITY';
  const assertFresh = () => {
    if (renewal) requireSameCredentialVersion(renewal.id, renewal);
    else if (input.versions !== vkIdAccountVersions()) throw new VkIdError('VK_ID_CONFLICT');
  };
  assertFresh();
  await verifyVkIdPhotoPermission(tokens);
  assertFresh();
  const destId = community ? await resolveManagedGroup(wall.groupId || '', accessToken) : grant.userId;
  assertFresh();
  const matching = (db.prepare("SELECT id FROM social_accounts WHERE platform='vk'").all() as { id: string }[])
    .filter(({ id }) => {
      const raw = decryptJson<Record<string, unknown>>(accountRow(id).credentials_encrypted);
      try {
        const dest = resolveVkDestination(raw);
        return dest.kind === wall.destinationKind && dest.id === destId;
      } catch { return false; }
    });
  if (matching.length > 1 || (uploaderId && matching[0]?.id !== uploaderId) || (renewal && matching[0]?.id !== renewal.id)) {
    throw new VkIdError('VK_ID_CONFLICT');
  }
  const before = matching[0] ? accountRow(matching[0].id) : null;
  const stored = before ? decryptJson<Record<string, unknown>>(before.credentials_encrypted) : null;
  const uploader = community && stored?.authKind === 'COMMUNITY';
  const oldGrant = stored?.vkIdGrant as VkIdGrant | undefined;
  if ((uploaderId && !uploader) || (stored && !uploader && stored.authKind !== 'USER')
      || (oldGrant && oldGrant.userId !== grant.userId)
      || (uploader && stored?.uploadUserId && stored.uploadUserId !== grant.userId)) {
    throw new VkIdError('VK_ID_OWNER');
  }
  if (!uploader && scopes.length && !scopes.includes('wall')) throw new VkIdError('VK_ID_WALL');
  const raw = normalizeCredentials('vk', uploader
    ? { ...stored, uploadAccessToken: accessToken }
    : { accessToken, apiVersion: '5.199', destinationKind: wall.destinationKind,
        ...(community ? { groupId: destId } : { userId: destId }) });
  const inspected = redactInspectionSecrets(await credentialInspector('vk', raw), { ...raw, vkIdGrant: grant });
  const profile = profileInput('vk', inspected);
  const built = buildCapabilityProfile(profile);
  const checked = verifiedPublisherCredentials('vk', raw, inspected, built);
  if (inspected.destination?.id !== destId || inspected.destination.kind !== wall.destinationKind
    || (uploader ? checked.authKind !== 'COMMUNITY' || !checked.textPublishReady
      : checked.authKind !== 'USER' || inspected.credential.ownerId !== grant.userId)) {
    throw new VkIdError('VK_ID_OWNER');
  }
  if (!uploader && !scopes.length) {
    const mask = inspected.credential.declaredPermissions?.find(value => value.startsWith('permission_mask:'));
    if (!(Number(mask?.split(':')[1]) & 8192)) throw new VkIdError('VK_ID_WALL');
  }
  const ready = built.semantic.publicationReadiness;
  if (ready.IMAGE.state !== 'READY' || ready.CAROUSEL.state !== 'READY' ||
      (uploader && (!checked.photoPublishReady || checked.uploadUserId !== grant.userId))) {
    throw vkIdPhotoFailure(inspected);
  }
  const video = ready.VIDEO.state === 'READY';
  const previousVideo = before && readCapabilityProfile(before.id).semantic?.publicationReadiness.VIDEO.state === 'READY';
  if (((previousVideo || stored?.videoPublishReady) && !video)
    || (uploader && video && checked.videoUploadUserId !== grant.userId)) throw new VkIdError('VK_ID_CONSENT');
  const credentials = { ...checked, vkIdGrant: grant };
  const encrypted = encryptJson(credentials);
  const accountId = before?.id || id('acc');
  const metadata = checkFailureMetadata(built, inspected);
  db.transaction(() => {
    assertFresh();
    if (before) {
      requireSameCredentialVersion(accountId, before);
      if (!renewal) requireNoPendingPublications(before);
      replaceSocialAccountCredentials(accountId, encrypted);
    } else {
      const now = nowIso();
      db.prepare(`INSERT INTO social_accounts
        (id,platform,name,credentials_encrypted,enabled,credential_version,created_at,updated_at)
        VALUES (?,'vk',?,?,0,1,?,?)`).run(accountId, wall.name, encrypted, now, now);
    }
    const capability = saveCapabilityProfile(accountId, {
      ...profile, lastCheckCode: metadata.code, lastCheckMessage: metadata.message
    });
    if (!before) persistNewAccountEnabled(accountId, hasReadyImplementedFormat('vk', capability));
  }).immediate();
  return { credentials, video, uploader };
}

export function needsVkIdRefresh(credentials: Record<string, unknown>): boolean {
  const grant = credentials.vkIdGrant as VkIdGrant | undefined;
  return !!grant && (!Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= Date.now() + 120_000);
}

// VK rotates refresh tokens. Concurrent jobs for a single credential share one exchange.
const renewing = new Map<string, { encrypted: string; operation: Promise<Record<string, unknown>> }>();
export async function refreshVkIdAccount(accountId: string, encrypted: string): Promise<Record<string, unknown>> {
  const active = renewing.get(accountId);
  if (active) {
    if (active.encrypted !== encrypted) throw new VkIdError('VK_ID_CONFLICT');
    return active.operation;
  }
  const before = accountRow(accountId);
  if (before.platform !== 'vk' || before.credentials_encrypted !== encrypted) throw new VkIdError('VK_ID_CONFLICT');
  const stored = decryptJson<Record<string, unknown>>(encrypted);
  if (!needsVkIdRefresh(stored)) return stored;
  const grant = stored.vkIdGrant as VkIdGrant;
  const operation = (async () => {
    const dest = resolveVkDestination(stored);
    if (dest.kind === 'PERSONAL' && grant.userId !== dest.id) throw new VkIdError('VK_ID_OWNER');
    const tokens = await renewVkId(grant);
    const saved = await saveVkIdAccess({
      renewal: before, tokens,
      wall: { destinationKind: dest.kind, groupId: dest.kind === 'COMMUNITY' ? dest.id : undefined, name: before.name }
    });
    return saved.credentials;
  })().catch(error => {
    if (error instanceof VkIdError && error.reason !== 'VK_ID_EXCHANGE') throw error;
    throw new VkIdError('VK_ID_REFRESH');
  });
  renewing.set(accountId, { encrypted, operation });
  try { return await operation; } finally { renewing.delete(accountId); }
}
