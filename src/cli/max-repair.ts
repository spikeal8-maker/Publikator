import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { config } from '../config.js';
import { maxFetch } from '../platforms/max-transport.js';

// No HTTP/MCP endpoint. No migration or DB creation on a misconfigured operator shell.
const messages = 'https://platform-api2.max.ru/messages';
const sevenDays = 7 * 86400_000;
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
class Stop extends Error {}
function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Stop(reason);
}

async function cover(source: AsyncIterable<Uint8Array>) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    check(size <= 8 * 1024 * 1024, 'COVER_TOO_LARGE');
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  const input = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    ? bytes : Buffer.from(bytes.toString('utf8').trim(), 'base64');
  check(input.length > 0, 'EMPTY_COVER');
  const png = sharp(input, { limitInputPixels: 1200 * 630, failOn: 'warning' });
  const meta = await png.metadata();
  check(meta.format === 'png' && meta.width === 1200 && meta.height === 630
    && (meta.pages ?? 1) === 1 && (meta.orientation ?? 1) === 1, 'EXPECTED_1200x630_PNG');
  // Full decode and metadata removal. Never crop, stretch or upload the input file verbatim.
  return { sha256: digest(input), image: new Blob([new Uint8Array(await png.png().toBuffer())], { type: 'image/png' }) };
}

async function local(postId: string, mid: string) {
  check(existsSync(config.dbPath), 'NO_DATABASE');
  const { db, event } = await import('../db.js');
  const { getContentRevision } = await import('../content-versioning.js');
  const { buildRevisionPublishInput } = await import('../publisher.js');
  const { requireString } = await import('../platforms/types.js');
  const targetQuery = db.prepare(`SELECT t.*, a.credentials_encrypted, a.credential_version,
       a.platform, p.ready_revision_id, p.body
    FROM posts p JOIN post_targets t ON t.post_id=p.id
    JOIN social_accounts a ON a.id=t.account_id
    JOIN content_revisions r ON r.id=p.ready_revision_id AND r.post_id=p.id AND r.content_version=p.content_version
    WHERE p.id=? AND p.status='PUBLISHED' AND p.publication_kind='FEED' AND p.content_format='IMAGE'
      AND r.body=p.body AND r.publication_kind='FEED' AND r.content_format='IMAGE'
      AND t.enabled=1 AND t.state='PUBLISHED' AND t.external_id=? AND t.published_at IS NOT NULL
      AND a.enabled=1 AND a.platform='max'
      AND NOT EXISTS (SELECT 1 FROM post_targets s WHERE s.post_id=p.id AND s.enabled=1 AND s.id<>t.id)`);
  function snapshot() {
    type Row = Parameters<typeof buildRevisionPublishInput>[0] & {
      ready_revision_id: string; credential_version: number; body: string; published_at: string;
    };
    const t = targetQuery.get(postId, mid) as Row | undefined;
    check(t, 'NOT_SINGLE_PUBLISHED_MAX_IMAGE');
    const revision = getContentRevision(t.ready_revision_id);
    const input = buildRevisionPublishInput(t, revision);
    check(input.publicationKind === 'FEED' && input.contentFormat === 'IMAGE' && input.media.length === 1
      && input.media[0]?.mime_type.startsWith('image/') && input.text.trim() && input.text === t.body,
      'REVISION_MISMATCH');
    const token = requireString(input.credentials, 'accessToken');
    const chat = requireString(input.credentials, 'chatId');
    const stamp = digest(JSON.stringify([postId, t.id, t.account_id, t.credential_version, chat, revision, mid, t.published_at]));
    return { stamp, token, chat, text: t.body, accountId: t.account_id, revisionId: revision.id };
  }
  const original = snapshot();
  const base = { postId, accountId: original.accountId };
  const unused = () => check(!db.prepare(`SELECT 1 FROM publication_events
    WHERE post_id=? AND event_type='max_repair_started' LIMIT 1`).get(postId), 'ALREADY_ATTEMPTED');
  unused();
  return {
    ...original,
    claim: db.transaction((data: object) => {
      unused();
      check(snapshot().stamp === original.stamp, 'LOCAL_CONFLICT');
      event({ ...base, type: 'max_repair_started', message: 'MAX. Начато изменение обложки, повтор запрещён.', data });
    }).immediate,
    finish(ok: boolean, data: object) {
      event({ ...base, type: ok ? 'max_repair_verified' : 'max_repair_unverified',
        level: ok ? 'info' : 'warning', data, message: ok
          ? 'MAX. Новая обложка и текст подтверждены чтением сообщения.'
          : 'MAX. Изменение сообщения не подтверждено. Проверьте вручную, не повторяйте.' });
    }
  };
}

// Accept only auto-detected, visible links. A reply, inline keyboard, custom
// anchor or other markup cannot be safely reproduced by this repair.
function links(markup: unknown, text: string) {
  if (markup == null) return [];
  check(Array.isArray(markup), 'UNKNOWN_MARKUP');
  return markup.map(m => {
    check(m?.type === 'link' && Number.isInteger(m.from) && m.from >= 0
      && Number.isInteger(m.length) && m.length > 0, 'UNSUPPORTED_MARKUP');
    const url = text.slice(m.from, m.from + m.length);
    check(/^https?:\/\/\S+$/i.test(url) && (!m.url || m.url === url), 'CUSTOM_LINK');
    return [url, m.from];
  });
}

async function read(token: string, mid: string, chat: string, text: string) {
  const response = await maxFetch(messages + '/' + encodeURIComponent(mid), {
    method: 'GET', headers: { Authorization: token }, signal: AbortSignal.timeout(15000)
  });
  check(response.ok, 'GET_HTTP_' + response.status);
  // Preserve exact integer IDs, even above 2^53. Node 22 supplies JSON source.
  const message = JSON.parse(await response.text(), (key, value, context?: { source?: string }) =>
    typeof value === 'number' && ['chat_id', 'photo_id', 'seq'].includes(key)
      ? context?.source ?? String(value) : value);
  const { recipient, body, timestamp } = message ?? {};
  check(body?.mid === mid && recipient?.chat_id === chat && !message.link, 'WRONG_MESSAGE');
  const kind = recipient.chat_type;
  check(kind === 'channel' || kind === 'chat', 'UNSUPPORTED_CHAT');
  check(Number.isSafeInteger(timestamp) && timestamp > Date.now() - sevenDays && timestamp <= Date.now() + 60000,
    'OUTSIDE_EDIT_WINDOW');
  check(body.text === text, 'TEXT_CONFLICT');
  const photos = body.attachments;
  check(Array.isArray(photos) && photos.length === 1 && photos[0]?.type === 'image', 'NOT_ONE_PHOTO');
  const photo = photos[0].payload?.photo_id;
  check(typeof photo === 'string' && /^-?\d+$/.test(photo), 'NO_PHOTO_ID');
  const urls = links(body.markup, text);
  const stamp = digest(JSON.stringify([mid, chat, kind, timestamp, body.seq, text, photo, urls, message.edited_at]));
  return { stamp, photo, kind, urls };
}

export async function repair(args: string[], stdin: AsyncIterable<Uint8Array>) {
  const [mode, postId, mid, confirmation, flag] = args;
  const apply = mode === '--apply';
  check(postId && mid && /^[\w-]{1,128}$/.test(postId) && /^mid\.[\w.-]{1,200}$/.test(mid)
    && (mode === '--preview' && args.length === 3 || apply && confirmation && /^[a-f0-9]{64}$/.test(confirmation)
      && (args.length === 4 || args.length === 5 && flag === '--allow-channel-notifications')), 'INVALID_ARGUMENTS');
  const file = await cover(stdin);
  const state = await local(postId, mid);
  const { token, chat, text } = state;
  const before = await read(token, mid, chat, text);
  const replacement = text.replace(/\n{3,}/g, '\n\n');
  const channel = before.kind === 'channel';
  const fingerprint = digest(JSON.stringify([state.stamp, before.stamp, file.sha256, replacement]));
  const audit = { postId, mid, revisionId: state.revisionId, sha256: file.sha256, fingerprint,
    removedLineBreaks: text.length - replacement.length, channelNotificationsPossible: channel };
  if (!apply) return { status: 'PREVIEW', ...audit };
  check(confirmation === fingerprint, 'STALE_CONFIRMATION');
  check(!channel || flag === '--allow-channel-notifications', 'CHANNEL_NOTIFICATIONS_REQUIRE_CONSENT');

  const { uploadMaxImage } = await import('../platforms/max.js');
  let attachment: string;
  try { attachment = await uploadMaxImage(token, file.image, 'cover.png'); }
  catch { throw new Stop('UPLOAD_FAILED'); }
  const current = await read(token, mid, chat, text);
  check(current.stamp === before.stamp, 'REMOTE_CONFLICT');
  state.claim(audit);
  let acknowledged = false;
  try {
    const response = await maxFetch(messages + '?message_id=' + encodeURIComponent(mid), {
      method: 'PUT', headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: replacement, attachments: [{ type: 'image', payload: { token: attachment } }],
        ...(channel ? {} : { notify: false }) }),
      signal: AbortSignal.timeout(30000)
    });
    acknowledged = response.ok && (await response.json() as { success?: boolean }).success === true;
  } catch { /* A lost response must never cause another PUT. */ }

  let verified = false;
  try {
    const after = await read(token, mid, chat, replacement);
    const expected = before.urls.map(([url, index]) =>
      [url, text.slice(0, Number(index)).replace(/\n{3,}/g, '\n\n').length]);
    verified = after.kind === before.kind && after.photo !== before.photo
      && JSON.stringify(after.urls) === JSON.stringify(expected);
  } catch { /* Record uncertain delivery without API response contents. */ }
  state.finish(verified && acknowledged, { ...audit, acknowledged, verified });
  check(verified && acknowledged, 'UNVERIFIED_DO_NOT_REPEAT');
  return { status: 'VERIFIED', ...audit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await repair(process.argv.slice(2), process.stdin))); }
  catch (error) {
    console.error(JSON.stringify({ status: 'STOPPED', reason: error instanceof Stop ? error.message : 'CHECK_FAILED' }));
    process.exitCode = 1;
  }
}
