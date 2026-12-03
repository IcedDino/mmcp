import express, { type ErrorRequestHandler } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Config } from './config/index.js';
import { createAccessVerifier } from './auth/access.js';
import { AcademicService } from './moodle/service.js';
import { MoodleClient } from './moodle/client.js';
import { createMcpServer } from './mcp/server.js';
export function createApp(
  config: Config,
  client: MoodleClient,
  verify = createAccessVerifier(config),
) {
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
      scopes_supported: ['moodle:read'],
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
  app.use('/mcp', async (req, res, next) => {
    if (req.headers.origin && !origins.has(req.headers.origin)) {
      res.status(403).json({ error: 'ORIGIN_DENIED' });
      return;
    }
    if (!(await verify(req.headers.authorization))) {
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
    res.once('close', () => {
      active--;
    });
    next();
  });
  app.post('/mcp', express.json({ limit: '64kb' }), async (req, res) => {
    const server = createMcpServer(new AcademicService(client));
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
  });
  app.all('/mcp', (_req, res) => {
    res.set('Allow', 'POST').status(405).end();
  });
  const errorHandler: ErrorRequestHandler = (_error, _req, res, _next) => {
    if (!res.headersSent) res.status(400).json({ error: 'INVALID_REQUEST' });
  };
  app.use(errorHandler);
  return app;
}
