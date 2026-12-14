import type { CapabilityProfileView, PublicationFormat } from './social-credential-capability.js';

export function previewAccess(profile: CapabilityProfileView, format: PublicationFormat) {
  // A past successful inspection is not live proof of delivery. Don't forward provider diagnostics.
  const check = profile.profileCurrent && profile.lastCheckStatus === 'SUCCESS'
    ? profile.semantic?.publicationReadiness[format] : undefined;
  const state = profile.lastCheckStatus === 'INVALID' && profile.profileCurrent ? 'BLOCKED'
    : profile.lastCheckStatus === 'UNAVAILABLE' ? 'UNAVAILABLE' : check?.state ?? 'UNKNOWN';
  const photo = check?.remediationCodes.includes('VK_USER_CREDENTIAL_REQUIRED');
  const video = check?.remediationCodes.includes('VK_VIDEO_USER_REQUIRED');
  const message = photo ? 'Для фото на стене VK добавьте пользовательский ключ загрузки в разделе «Соцсети». Одного ключа сообщества недостаточно.'
    : video ? 'Для видео VK нужен пользовательский ключ с правом video и доступом к сообществу.'
    : state === 'READY' ? 'При последней проверке доступ для этого формата подтверждён.'
    : state === 'NOT_IMPLEMENTED' ? 'Формат пока не поддерживается.'
    : state === 'BLOCKED' || state === 'SETUP_REQUIRED' ? 'Отправка недоступна. Проверьте права подключения в разделе «Соцсети».'
    : 'Доступ для этого формата не подтверждён. Проверьте подключение в разделе «Соцсети».';
  return { format, state, checkedAt: profile.checkedAt, message,
    code: photo ? 'VK_USER_CREDENTIAL_REQUIRED' : video ? 'VK_VIDEO_USER_REQUIRED' : 'ACCESS_' + state };
}
