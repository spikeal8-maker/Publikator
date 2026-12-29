import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { vkIdReturnUrl } from '../platforms/vk-id.js';
import { VkMiniError, miniAuthorize, miniClientId, allowMiniSelection, parseMiniResponse, exchangeMiniCode } from '../platforms/vk-mini.js';
import { attachVkOauthUploader, checkMiniTarget, type VkMiniTarget } from '../social-account-credentials.js';

type Attempt = { target: VkMiniTarget; clientId: string; manual: boolean; state: string; until: number };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function registerVkMiniRoutes(app: FastifyInstance, isOwner: (owner: string | undefined) => boolean) {
  // One live challenge per authenticated session. Nothing secret goes into the pending set.
  const attempts = new Map<string, Attempt>();
  const options = { logLevel: 'silent' as const, bodyLimit: 16384 };
  function context(request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const session = request.cookies.publikator_session;
    if (!session || !isOwner(session)) {
      reply.code(401).send({ error: 'Требуется вход' });
      return;
    }
    let origin: string | undefined;
    try { origin = new URL(vkIdReturnUrl()).origin; } catch { /* reject below */ }
    if ((!allowMiniSelection() && !miniClientId()) || !origin || request.headers.origin !== origin || request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      reply.code(403).send({ error: new VkMiniError('VK_MINI_CONFIG').message });
      return;
    }
    return { manual: allowMiniSelection(), sessionKey: digest(session) };
  }
  function failure(reply: FastifyReply, error: unknown) {
    const safe = error instanceof VkMiniError ? error : new VkMiniError('VK_MINI_CONFLICT');
    return reply.code(safe.reason === 'VK_MINI_CONFLICT' ? 409 : 400).send({ error: safe.message });
  }

  app.get('/api/vk/mini/config', options, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!isOwner(request.cookies.publikator_session)) return reply.code(401).send({ error: 'Требуется вход' });
    return { clientId: miniClientId(), allowSelection: allowMiniSelection() };
  });

  app.post('/api/vk/mini/start', options, async (request, reply) => {
    const ctx = context(request, reply);
    if (!ctx) return reply;
    try {
      const body = request.body as (Partial<VkMiniTarget> & { clientId?: unknown }) | null;
      if (!body || typeof body.accountId !== 'string' || !/^[\w-]{1,150}$/.test(body.accountId)
        || typeof body.groupId !== 'string' || !/^[1-9]\d{0,14}$/.test(body.groupId)
        || typeof body.expectedCredentialVersion !== 'number' || !Number.isSafeInteger(body.expectedCredentialVersion)) {
        throw new VkMiniError('VK_MINI_GROUP');
      }
      const { accountId, groupId, expectedCredentialVersion } = body;
      const target = { accountId, groupId, expectedCredentialVersion };
      const clientId = miniClientId(body.clientId);
      if (!clientId) throw new VkMiniError('VK_MINI_ID');
      checkMiniTarget(target);
      const now = Date.now();
      for (const [key, attempt] of attempts) if (attempt.until <= now) attempts.delete(key);
      const state = randomBytes(32).toString('base64url');
      attempts.set(ctx.sessionKey, { clientId, manual: ctx.manual, target, state: digest(state), until: now + 600000 });
      return { authorizationUrl: miniAuthorize(clientId, state), clientId };
    } catch (error) { return failure(reply, error); }
  });

  app.post('/api/vk/mini/finish', options, async (request, reply) => {
    const ctx = context(request, reply);
    if (!ctx) return reply;
    try {
      const body = request.body as { authorizationResponse?: unknown; clientSecret?: unknown; accountId?: unknown } | null;
      const pending = attempts.get(ctx.sessionKey);
      if (!pending || pending.manual !== ctx.manual || pending.clientId !== miniClientId(pending.clientId) ||
          pending.until <= Date.now() || pending.target.accountId !== body?.accountId) {
        throw new VkMiniError('VK_MINI_STATE');
      }
      if (body && 'clientId' in body) throw new VkMiniError('VK_MINI_STATE');
      const { state, code } = parseMiniResponse(body?.authorizationResponse);
      if (digest(state) !== pending.state) throw new VkMiniError('VK_MINI_STATE');
      // Consume before the first await. A second attempt cannot repeat an uncertain exchange.
      attempts.delete(ctx.sessionKey);
      checkMiniTarget(pending.target);
      const { grant, accessToken } = await exchangeMiniCode(pending.clientId, code, body?.clientSecret);
      if (pending.manual !== allowMiniSelection() || miniClientId(pending.clientId) !== pending.clientId ||
          !isOwner(request.cookies.publikator_session)) throw new VkMiniError('VK_MINI_STATE');
      await attachVkOauthUploader({
        ...pending.target, userId: grant.userId, uploadAccessToken: accessToken, miniGrant: pending.manual ? { ...grant, ownerSelected: true } : grant
      });
      return { ok: true, expiresAt: new Date(grant.expiresAt).toISOString() };
    } catch (error) { return failure(reply, error); }
  });
}
