import express, { type ErrorRequestHandler } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Config } from './config/index.js';
import { createIdentityVerifier, type AccessIdentity } from './auth/access.js';
import { AccountCredentials } from './auth/accounts.js';
import { siteSchema } from './moodle/schemas.js';
import { z } from 'zod';
import { AcademicService } from './moodle/service.js';
import { MoodleClient } from './moodle/client.js';
import { createMcpServer } from './mcp/server.js';
import { UploadService } from './uploads/service.js';
export function createApp(
  config: Config,
  clientSource: MoodleClient | ((identity: AccessIdentity) => MoodleClient),
  verify = createIdentityVerifier(config),
  accounts?: AccountCredentials,
) {
  if (config.MULTI_USER && (typeof clientSource !== 'function' || !accounts))
    throw new Error('Multi-user mode requires isolated account credentials and a client factory.');
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Referrer-Policy': 'no-referrer',
    });
    if (config.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  if (config.AUTH_MODE === 'oauth') {
    const metadata = {
      resource: `${config.PUBLIC_URL}/mcp`,
      authorization_servers: [config.OAUTH_ISSUER],
      scopes_supported: [
        'moodle:read',
        ...(config.ENABLE_ASSIGNMENT_UPLOADS ? ['moodle:write'] : []),
        ...(config.MULTI_USER ? ['moodle:link'] : []),
      ],
      bearer_methods_supported: ['header'],
    };
    app.get(
      ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'],
      (_req, res) => res.json(metadata),
    );
  }
  const origins = new Set([
    config.PUBLIC_URL,
    ...config.ALLOWED_ORIGINS.split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  ]);
  let active = 0;
  // This provisioning route is separate from MCP so Moodle credentials never
  // enter chat/tool arguments. It is enabled only with isolated account storage.
  if (config.MULTI_USER && accounts) {
    let linking = 0;
    const attempts = new Map<string, { count: number; expires: number }>();
    const linkGuard: express.RequestHandler = async (req, res, next) => {
      if (req.headers.origin && !origins.has(req.headers.origin)) {
        res.status(403).json({ error: 'ORIGIN_DENIED' });
        return;
      }
      const identity = await verify(req.headers.authorization);
      if (!identity?.scopes.includes('moodle:link')) {
        res.status(401).json({ error: 'ACCOUNT_LINK_AUTH_REQUIRED' });
        return;
      }
      if (req.method === 'POST') {
        for (const [key, value] of attempts) if (value.expires < Date.now()) attempts.delete(key);
        const key = accounts.identityKey(identity);
        const attempt = attempts.get(key);
        if ((attempt?.count ?? 0) >= 5 || (!attempt && attempts.size >= 1024)) {
          res.set('Retry-After', '300').status(429).json({ error: 'LINK_RATE_LIMIT' });
          return;
        }
        attempts.set(key, {
          count: (attempt?.count ?? 0) + 1,
          expires: attempt?.expires ?? Date.now() + 300_000,
        });
      }
      if (linking >= 2) {
        res.set('Retry-After', '5').status(429).json({ error: 'BUSY' });
        return;
      }
      linking++;
      res.once('close', () => {
        linking--;
      });
      res.locals.identity = identity;
      next();
    };
    app.get('/account/moodle-token', linkGuard, async (_req, res) => {
      let linked = false;
      try {
        await accounts.read(res.locals.identity);
        linked = true;
      } catch {
        /* Missing or expired records remain private. */
      }
      res.json({ can_link: true, linked });
    });
    app.post(
      '/account/moodle-token',
      linkGuard,
      express.json({ limit: '2kb' }),
      async (req, res) => {
        const parsed = z
          .object({ token: z.string().regex(/^[a-f0-9]{32}$/i) })
          .strict()
          .safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'INVALID_TOKEN_INPUT' });
          return;
        }
        let count: number;
        try {
          const check = new MoodleClient(config.MOODLE_URL, async () => parsed.data.token);
          const info = await check.call('core_webservice_get_site_info', {}, siteSchema, true);
          count = info.data.functions.length;
        } catch {
          res.status(400).json({ error: 'MOODLE_LINK_NOT_VALIDATED' });
          return;
        }
        try {
          await accounts.write(res.locals.identity, {
            token: parsed.data.token,
            createdAt: new Date().toISOString(),
          });
          res.json({
            linked: true,
            available_function_count: count,
            token_expiration: 'unknown',
          });
        } catch {
          res.status(500).json({ error: 'ACCOUNT_STORAGE_UNAVAILABLE' });
        }
      },
    );
    app.delete('/account/moodle-token', linkGuard, async (_req, res) => {
      try {
        await accounts.remove(res.locals.identity);
        res.json({ disconnected: true });
      } catch {
        res.status(500).json({ error: 'DISCONNECT_FAILED' });
      }
    });
  }
  app.use('/mcp', async (req, res, next) => {
    if (req.headers.origin && !origins.has(req.headers.origin)) {
      res.status(403).json({ error: 'ORIGIN_DENIED' });
      return;
    }
    const identity = await verify(req.headers.authorization);
    if (!identity?.scopes.includes('moodle:read')) {
      res.set(
        'WWW-Authenticate',
        config.AUTH_MODE === 'oauth'
          ? `Bearer resource_metadata="${config.PUBLIC_URL}/.well-known/oauth-protected-resource/mcp", scope="moodle:read"`
          : 'Bearer',
      );
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    if (active >= 4) {
      res.set('Retry-After', '2').status(429).json({ error: 'BUSY' });
      return;
    }
    active++;
    res.locals.identity = identity;
    res.locals.canWrite =
      config.ENABLE_ASSIGNMENT_UPLOADS && identity.scopes.includes('moodle:write');
    res.once('close', () => {
      active--;
    });
    next();
  });
  app.post(
    '/mcp',
    express.json({ limit: config.ENABLE_ASSIGNMENT_UPLOADS ? '12mb' : '64kb' }),
    async (req, res) => {
      const client =
        typeof clientSource === 'function' ? clientSource(res.locals.identity) : clientSource;
      const server = createMcpServer(
        new AcademicService(
          client,
          undefined,
          config.MULTI_USER
            ? `Run npm run auth:browser -- --server ${config.PUBLIC_URL} to link your own Moodle account.`
            : undefined,
        ),
        config.ENABLE_ASSIGNMENT_UPLOADS ? new UploadService(client) : undefined,
        {
          canWrite: res.locals.canWrite,
          fileHosts: config.FILE_DOWNLOAD_HOSTS.split(',').map((h) => h.trim()),
          resourceMetadata: `${config.PUBLIC_URL}/.well-known/oauth-protected-resource/mcp`,
        },
      );
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.once('close', () => {
        void transport.close();
        void server.close();
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch {
        if (!res.headersSent) res.status(500).json({ error: 'MCP_REQUEST_FAILED' });
      }
    },
  );
  app.all('/mcp', (_req, res) => {
    res.set('Allow', 'POST').status(405).end();
  });
  const errorHandler: ErrorRequestHandler = (_error, _req, res, _next) => {
    if (!res.headersSent) res.status(400).json({ error: 'INVALID_REQUEST' });
  };
  app.use(errorHandler);
  return app;
}
