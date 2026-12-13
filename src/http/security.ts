import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CSP = [
  "default-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'"
].join('; ');

function configuredPublicOrigin(): string | null {
  if (!config.publicBaseUrl) return null;
  try {
    const url = new URL(config.publicBaseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

const PUBLIC_ORIGIN = configuredPublicOrigin();
const PUBLIC_HTTPS = PUBLIC_ORIGIN?.startsWith('https://') ?? false;

function exactRequestOrigin(request: FastifyRequest, originHeader: string): boolean {
  let origin: URL;
  try {
    origin = new URL(originHeader);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) return false;

  if (PUBLIC_ORIGIN) return origin.origin === PUBLIC_ORIGIN;

  const requestHost = request.headers.host?.trim().toLowerCase();
  if (!requestHost) return false;
  return origin.host.toLowerCase() === requestHost;
}

/**
 * Owner grant mutations require a browser Origin even when a non-browser
 * client could otherwise omit it. No cross-origin cookies or bearer fallback.
 */
export function ownerMutationOriginMatches(request: FastifyRequest): boolean {
  const raw = request.headers.origin;
  return typeof raw === 'string' && exactRequestOrigin(request, raw);
}

export async function registerBrowserSecurity(app: FastifyInstance): Promise<void> {
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/api/integration/v1/')) return;
    if (!request.url.startsWith('/api/') || !MUTATING_METHODS.has(request.method)) return;

    const rawOrigin = request.headers.origin;
    if (rawOrigin === undefined) return;
    if (typeof rawOrigin !== 'string' || !exactRequestOrigin(request, rawOrigin)) {
      return reply.code(403).send({ error: 'Запрос отклонён: недопустимый Origin' });
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    const chat = request.url.split('?',1)[0] === '/assistant.html';
    reply.header('permissions-policy', chat
      ? 'camera=(), microphone=(self), geolocation=()'
      : 'camera=(), microphone=(), geolocation=()');
    reply.header('content-security-policy', CSP);
    reply.header('cross-origin-opener-policy', 'same-origin');

    reply.header(
      'cross-origin-resource-policy',
      request.url.startsWith('/public-media/') ? 'cross-origin' : 'same-origin'
    );

    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    if (PUBLIC_HTTPS) reply.header('strict-transport-security', 'max-age=31536000');
    return payload;
  });
}
