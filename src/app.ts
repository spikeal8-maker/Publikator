import { registerPersonalLogin } from './http/max-personal-login.js';
import { registerPersonalDraft } from './http/max-personal-draft.js';
import fs from 'node:fs';
import { createOwnerTools } from './owner-tools.js';
import { registerOwnerAssistant } from './http/owner-assistant.js';
import { registerChatGPTIssuer } from './http/agent-oauth.js';
import { registerChatGPTMcp } from './http/chatgpt-mcp.js';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { registerBrowserSecurity } from './http/security.js';
import { registerAgentBearerBoundary } from './http/agent-bearer-boundary.js';
import { registerAgentMachineReadRoutes } from './http/agent-machine-capabilities.js';
import { registerAgentProjectReadRoutes } from './http/agent-projects.js';
import { registerAgentAccountReadRoutes } from './http/agent-accounts.js';
import { registerAgentSourceReadRoutes } from './http/agent-sources.js';
import { registerAgentTextDraftRoutes } from './http/agent-text-drafts.js';
import { registerAgentDraftEditRoutes } from './http/agent-draft-edits.js';
import { registerAgentOwnedDraftReadRoutes } from './http/agent-owned-drafts.js';
import { registerMaintenanceGuard } from './http/maintenance.js';
import { registerLegacyBackupBlocker } from './http/legacy-backups.js';
import { registerRoutes } from './http/routes.js';
import { registerOwnerAgentRegistryRoutes } from './http/owner-agent-registry.js';
import { registerTargetOverrideRoutes } from './http/target-overrides.js';
import { registerMediaOrderRoutes } from './http/media-order.js';
import { registerPublicationMediaFiles } from './http/publication-media-files.js';
import { registerBackupBundleRoutes } from './http/backup-bundles.js';
import { registerContentPlanRoutes } from './http/content-plan.js';
import { registerContentPlanV3Routes } from './http/content-plan-v3.js';
import { registerDiagnosticsRoutes } from './http/diagnostics.js';
import { registerReleaseGateRoutes } from './http/release-gate.js';
import { registerEditorialLifecycleRoutes } from './http/editorial-lifecycle.js';
import { registerCalendarRoutes } from './http/calendar.js';
import { registerContentLibraryRoutes } from './http/content-library.js';
import { registerPlatformCapabilityRoutes } from './http/platform-capabilities.js';
import { registerPlatformPreviewRoutes } from './http/platform-previews.js';
import { registerEditorialDashboardRoutes } from './http/editorial-dashboard.js';
import { registerVideoMediaRoutes } from './http/video-media.js';
import { registerPublicationUnitRoutes } from './http/publication-units.js';
import { registerGoogleSheetsRoutes } from './http/google-sheets.js';
import { registerGoogleDriveMediaRoutes } from './http/google-drive-media.js';
import { registerYandexDiskMediaRoutes } from './http/yandex-disk-media.js';
import { registerRevisionHistoryRoutes } from './http/revision-history.js';
import { registerTemplateRoutes } from './http/templates.js';
import { registerIntegrationApiRoutes } from './http/integration-api.js';
import { registerVkOauthRoutes } from './http/vk-oauth.js';
import { registerSocialConnectionObservability, socialLogPath } from './http/social-connection-observability.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      serializers: {
        req: (request: { method?: string; url?: string; headers?: { host?: string }; socket?: { remoteAddress?: string; remotePort?: number } }) => ({
          method: request.method,
          url: socialLogPath(request.url || '/'),
          host: request.headers?.host,
          remoteAddress: request.socket?.remoteAddress,
          remotePort: request.socket?.remotePort
        })
      }
    },
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: config.trustProxy
  });
  const ownerTools = createOwnerTools(app);
  // Mandatory Agent Bearer barrier precedes the legacy admin-cookie hook.
  await registerAgentBearerBoundary(app);
  await registerBrowserSecurity(app);
  await app.register(cookie);
  await app.register(multipart);
  await app.register(fastifyStatic, { root: config.publicDir, prefix: '/' });
  await registerPublicationMediaFiles(app);
  await registerMaintenanceGuard(app);
  await registerLegacyBackupBlocker(app);
  registerSocialConnectionObservability(app);
  await registerRoutes(app);
  await registerAgentMachineReadRoutes(app);
  await registerAgentProjectReadRoutes(app);
  await registerAgentAccountReadRoutes(app);
  await registerAgentSourceReadRoutes(app);
  await registerAgentTextDraftRoutes(app);
  await registerAgentDraftEditRoutes(app);
  await registerAgentOwnedDraftReadRoutes(app);
  await registerOwnerAgentRegistryRoutes(app);
  await registerVkOauthRoutes(app);
  await registerIntegrationApiRoutes(app);
  await registerVideoMediaRoutes(app);
  await registerEditorialLifecycleRoutes(app);
  await registerCalendarRoutes(app);
  registerPersonalLogin(app);
  registerPersonalDraft(app);
  await registerContentLibraryRoutes(app);
  await registerRevisionHistoryRoutes(app);
  await registerTemplateRoutes(app);
  await registerPlatformCapabilityRoutes(app);
  await registerPlatformPreviewRoutes(app);
  await registerEditorialDashboardRoutes(app);
  await registerTargetOverrideRoutes(app);
  await registerMediaOrderRoutes(app);
  await registerPublicationUnitRoutes(app);
  await registerBackupBundleRoutes(app);
  await registerContentPlanRoutes(app);
  await registerContentPlanV3Routes(app);
  await registerGoogleDriveMediaRoutes(app);
  await registerYandexDiskMediaRoutes(app);
  await registerGoogleSheetsRoutes(app);
  await registerDiagnosticsRoutes(app);
  await registerReleaseGateRoutes(app);
  const issuer = await registerChatGPTIssuer(app);
  await registerChatGPTMcp(app, issuer);
  await registerOwnerAssistant(app, ownerTools, issuer ? { url: issuer.resource, agentId: issuer.agentId } : null);

  app.setNotFoundHandler((request, reply) => {
    const pathname=request.url.split(/[?#]/, 1)[0] ?? '';
    // Unknown MCP paths must never fall back to the browser SPA.
    if (pathname === '/mcp' || pathname.startsWith('/mcp/') || pathname.startsWith('/oauth/')
      || pathname.startsWith('/.well-known/oauth-') || pathname === '/.well-known/openid-configuration'
      || request.url.startsWith('/api/') || request.url.startsWith('/public-media/')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    return reply.type('text/html').send(fs.createReadStream(`${config.publicDir}/index.html`));
  });

  return app;
}
