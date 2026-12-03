import { describe, it, expect, afterAll, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { MoodleClient } from '../src/moodle/client.js';
import { createAccessVerifier } from '../src/auth/access.js';
import { AccountCredentials, accountClientFactory } from '../src/auth/accounts.js';
const servers: Server[] = [];
const canListen = await new Promise<boolean>((resolve) => {
  const probe = createServer();
  probe.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPERM' || error.code === 'EACCES') resolve(false);
    else throw error;
  });
  probe.listen(0, '127.0.0.1', () => probe.close(() => resolve(true)));
});
afterAll(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('address');
  return `http://127.0.0.1:${addr.port}`;
}
const apiKey = 'x'.repeat(48);
const config = loadConfig({
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  MCP_API_KEY: apiKey,
});
const moodle = new MoodleClient('https://aulavirtual.uaa.mx', async () => {
  throw Error('no credentials');
});
describe.skipIf(!canListen)('HTTP boundary', () => {
  it('isolates OAuth users, protects account linking and removes only the authenticated user’s record', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'uaa-http-accounts-'));
    const nativeFetch = globalThis.fetch;
    try {
      const cfg = loadConfig({
        TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
        AUTH_MODE: 'oauth',
        OAUTH_ISSUER: 'https://issuer.example/',
        OAUTH_JWKS_URL: 'https://issuer.example/keys',
        OAUTH_AUDIENCE: 'https://server.example/mcp',
        MULTI_USER: 'true',
        TOKEN_DIRECTORY: directory,
        ENABLE_ASSIGNMENT_UPLOADS: 'true',
      });
      const records = new AccountCredentials(directory, Buffer.alloc(32, 1));
      const alice = {
        issuer: 'https://issuer.example/',
        subject: 'alice',
        scopes: ['moodle:read', 'moodle:link'],
      };
      const bob = { ...alice, subject: 'bob' };
      await records.write(alice, { token: 'a'.repeat(32), createdAt: 'now' });
      const upstream: typeof fetch = async (_url, init) => {
        const params = new URLSearchParams(String(init?.body));
        const isAlice = params.get('wstoken') === 'a'.repeat(32);
        return Response.json(
          params.get('wsfunction') === 'core_webservice_get_site_info'
            ? { userid: isAlice ? 1 : 2, functions: [{ name: 'core_enrol_get_users_courses' }] }
            : [
                {
                  id: isAlice ? 11 : 22,
                  fullname: isAlice ? 'Alice course' : 'Bob course',
                  shortname: 'C',
                },
              ],
        );
      };
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
        String(input).startsWith('https://aulavirtual.uaa.mx')
          ? upstream(input, init)
          : nativeFetch(input, init),
      );
      const app = createApp(
        cfg,
        accountClientFactory(records, cfg.MOODLE_URL, upstream),
        async (header) =>
          header === 'Bearer alice'
            ? alice
            : header === 'Bearer bob'
              ? bob
              : header === 'Bearer read-only'
                ? { ...alice, scopes: ['moodle:read'] }
                : undefined,
        records,
      );
      const base = await listen(createServer(app));
      const call = async (who: string, name: string) => {
        const response = await nativeFetch(base + '/mcp', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + who,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: {} },
          }),
        });
        return (await response.json()).result.structuredContent;
      };
      expect(await call('bob', 'get_auth_status')).toMatchObject({
        data: { authenticated: false },
      });
      expect(await call('alice', 'get_courses')).toMatchObject({ data: { items: [{ id: 11 }] } });
      for (const who of ['invalid', 'read-only'])
        expect(
          (
            await nativeFetch(base + '/account/moodle-token', {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + who, 'Content-Type': 'application/json' },
              body: JSON.stringify({ token: 'b'.repeat(32) }),
            })
          ).status,
        ).toBe(401);
      expect(
        (
          await nativeFetch(base + '/account/moodle-token', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer bob',
              Origin: 'https://evil.example',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ token: 'b'.repeat(32) }),
          })
        ).status,
      ).toBe(403);
      const link = await nativeFetch(base + '/account/moodle-token', {
        method: 'POST',
        headers: { Authorization: 'Bearer bob', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'b'.repeat(32) }),
      });
      expect(link.status).toBe(200);
      expect(await link.json()).toMatchObject({ linked: true });
      expect(await call('bob', 'get_courses')).toMatchObject({ data: { items: [{ id: 22 }] } });
      expect(await call('alice', 'get_courses')).toMatchObject({ data: { items: [{ id: 11 }] } });
      const unlink = await nativeFetch(base + '/account/moodle-token', {
        method: 'DELETE',
        headers: { Authorization: 'Bearer bob' },
      });
      expect(unlink.status).toBe(200);
      expect(await call('bob', 'get_auth_status')).toMatchObject({
        data: { authenticated: false },
      });
      expect(await call('alice', 'get_auth_status')).toMatchObject({
        data: { authenticated: true },
      });
    } finally {
      vi.restoreAllMocks();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('keeps liveness public, protects all MCP methods, validates origin and JSON, and permits an authenticated SDK handshake', async () => {
    const base = await listen(createServer(createApp(config, moodle)));
    expect((await fetch(base + '/health')).status).toBe(200);
    for (const method of ['GET', 'POST', 'DELETE'])
      expect((await fetch(base + '/mcp', { method })).status).toBe(401);
    expect(
      (
        await fetch(base + '/mcp', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, Origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(base + '/mcp', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: '{',
        })
      ).status,
    ).toBe(400);
    expect(
      (await fetch(base + '/mcp', { headers: { Authorization: `Bearer ${apiKey}` } })).status,
    ).toBe(405);
    const client = new Client({ name: 'integration', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
        requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
      }),
    );
    try {
      expect((await client.listTools()).tools).toHaveLength(13);
    } finally {
      await client.close();
    }
  });
  it('advertises OAuth resource metadata and challenges unauthorized clients', async () => {
    const oauth = {
      ...config,
      AUTH_MODE: 'oauth' as const,
      OAUTH_ISSUER: 'https://issuer.example/',
      OAUTH_JWKS_URL: 'https://issuer.example/keys',
      OAUTH_AUDIENCE: 'https://server.example/mcp',
      OAUTH_SUBJECT: 'owner',
    };
    const base = await listen(createServer(createApp(oauth, moodle)));
    const meta = await fetch(base + '/.well-known/oauth-protected-resource/mcp');
    expect(await meta.json()).toMatchObject({
      resource: 'http://localhost:3000/mcp',
      scopes_supported: ['moodle:read'],
    });
    const denied = await fetch(base + '/mcp');
    expect(denied.status).toBe(401);
    expect(denied.headers.get('www-authenticate')).toContain('resource_metadata');
  });
});
describe('OAuth signature and identity checks', () => {
  it('accepts only a signed current access token for the configured audience, owner and scope', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
    const issuer = 'https://issuer.example/';
    const audience = 'https://server.example/mcp';
    const jwksUrl = 'https://issuer.example/keys';
    const verify = createAccessVerifier(
      {
        ...config,
        AUTH_MODE: 'oauth',
        OAUTH_ISSUER: issuer,
        OAUTH_JWKS_URL: jwksUrl,
        OAUTH_AUDIENCE: audience,
        OAUTH_SUBJECT: 'owner',
      },
      async () =>
        new Response(JSON.stringify({ keys: [jwk] }), {
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    async function jwt(overrides: Record<string, unknown> = {}) {
      return new SignJWT({
        sub: 'owner',
        iss: issuer,
        aud: audience,
        scope: 'moodle:read',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 60,
        ...overrides,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .sign(privateKey);
    }
    expect(await verify('Bearer ' + (await jwt()))).toBe(true);
    for (const overrides of [
      { sub: 'other' },
      { aud: 'wrong' },
      { iss: 'https://other.example/' },
      { scope: 'write' },
      { exp: 1 },
    ])
      expect(await verify('Bearer ' + (await jwt(overrides)))).toBe(false);
    expect(await verify('Bearer invalid.jwt.token')).toBe(false);
  });
});

// Exercise the actual SDK HTTP protocol core even where OS socket binding is prohibited.
it('serves stateless Streamable HTTP initialization, tool discovery and an authenticated-status read without sockets', async () => {
  const { WebStandardStreamableHTTPServerTransport } =
    await import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js');
  const { createMcpServer } = await import('../src/mcp/server.js');
  const { AcademicService } = await import('../src/moodle/service.js');
  const upstream = new MoodleClient(
    'https://aulavirtual.uaa.mx',
    async () => 'a'.repeat(32),
    async () => new Response(JSON.stringify({ userid: 42, functions: [] })),
    async () => {},
  );
  async function request(method: string, params: Record<string, unknown>) {
    const server = createMcpServer(new AcademicService(upstream));
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(
        new Request('https://server.example/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': '2025-11-25',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        }),
      );
      expect(response.status).toBe(200);
      return await response.json();
    } finally {
      await transport.close();
      await server.close();
    }
  }
  expect(
    (
      await request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
    ).result.serverInfo.name,
  ).toBe('uaa-moodle');
  expect((await request('tools/list', {})).result.tools).toHaveLength(13);
  expect(
    (await request('tools/call', { name: 'get_auth_status', arguments: {} })).result
      .structuredContent,
  ).toMatchObject({ ok: true, data: { authenticated: true } });
});
