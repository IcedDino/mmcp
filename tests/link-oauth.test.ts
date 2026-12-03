import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
const network = vi.hoisted(() => ({ handler: undefined as unknown, closed: vi.fn() }));
vi.mock('node:http', () => ({
  createServer: (handler: unknown) => {
    network.handler = handler;
    const server = new EventEmitter() as EventEmitter & {
      listen: (_port: number, _host: string, callback: () => void) => void;
      closeAllConnections: () => void;
      close: (callback: () => void) => void;
    };
    server.listen = (_port, _host, callback) => callback();
    server.closeAllConnections = network.closed;
    server.close = (callback) => callback();
    return server;
  },
}));
import { authorizeAccount } from '../src/auth/link-client.js';
const issuer = 'https://issuer.example/';
const server = 'https://server.example';
function callback(raw: string) {
  const res = {
    status: 200,
    setHeader: vi.fn(),
    writeHead(code: number) {
      this.status = code;
      return this;
    },
    end: vi.fn(),
  };
  (network.handler as (req: unknown, res: unknown) => void)(
    { method: 'GET', headers: { host: '127.0.0.1:8766' }, url: raw },
    res,
  );
  return res;
}
describe('public-client account-link OAuth', () => {
  it('bootstraps a read-only owner with pinned discovery before remote OAuth is enabled', async () => {
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe(issuer + 'token');
      const params = new URLSearchParams(String(init?.body));
      expect(params.get('client_secret')).toBeNull();
      expect(params.get('resource')).toBe(server + '/mcp');
      expect(params.get('code')).toBe('owner-code');
      return Response.json({
        access_token: 'owner-access',
        token_type: 'Bearer',
        scope: 'moodle:read',
      });
    });
    const token = await authorizeAccount({
      server,
      issuer,
      clientId: 'public-owner',
      scopes: 'moodle:read',
      fetcher,
      initialDiscovery: {
        authorizationServerUrl: issuer,
        authorizationServerMetadata: {
          issuer,
          authorization_endpoint: issuer + 'authorize',
          token_endpoint: issuer + 'token',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          authorization_response_iss_parameter_supported: true,
        },
        resourceMetadata: { resource: server + '/mcp', authorization_servers: [issuer] },
      },
      open: async (url) => {
        expect(url.searchParams.get('scope')).toBe('moodle:read');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        const state = url.searchParams.get('state')!;
        expect(
          callback('/oauth/callback?' + new URLSearchParams({ state, code: 'owner-code' })).status,
        ).toBe(400);
        expect(
          callback(
            '/oauth/callback?' + new URLSearchParams({ state, code: 'owner-code', iss: issuer }),
          ).status,
        ).toBe(200);
      },
    });
    expect(token).toBe('owner-access');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects a pinned discovery resource mismatch before opening the browser', async () => {
    const open = vi.fn();
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      authorizeAccount({
        server,
        issuer,
        clientId: 'public-owner',
        open,
        fetcher,
        initialDiscovery: {
          authorizationServerUrl: issuer,
          authorizationServerMetadata: {
            issuer,
            authorization_endpoint: issuer + 'authorize',
            token_endpoint: issuer + 'token',
            response_types_supported: ['code'],
          },
          resourceMetadata: {
            resource: 'https://wrong.example/mcp',
            authorization_servers: [issuer],
          },
        },
      }),
    ).rejects.toThrow('OAuth discovery does not match');
    expect(open).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('uses SDK discovery and PKCE, rejects forged state/issuer and exchanges only the correlated code', async () => {
    let challenge = '';
    let tokenCalls = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'server.example')
        return Response.json({
          resource: server + '/mcp',
          authorization_servers: [issuer],
          scopes_supported: ['moodle:read', 'moodle:link'],
        });
      if (url.pathname.includes('.well-known'))
        return Response.json({
          issuer,
          authorization_endpoint: issuer + 'authorize',
          token_endpoint: issuer + 'token',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      if (url.pathname === '/token') {
        tokenCalls++;
        const params = new URLSearchParams(String(init?.body));
        expect(params.get('client_id')).toBe('public-linker');
        expect(params.get('code')).toBe('valid-code');
        expect(params.get('client_secret')).toBeNull();
        expect(params.get('resource')).toBe(server + '/mcp');
        expect(params.get('redirect_uri')).toBe('http://127.0.0.1:8766/oauth/callback');
        expect(createHash('sha256').update(params.get('code_verifier')!).digest('base64url')).toBe(
          challenge,
        );
        return Response.json({
          access_token: 'account-access',
          token_type: 'Bearer',
          expires_in: 60,
          scope: 'moodle:read moodle:link',
        });
      }
      throw new Error('Unexpected test URL');
    };
    const token = await authorizeAccount({
      server,
      issuer,
      clientId: 'public-linker',
      fetcher,
      open: async (url) => {
        expect(url.origin).toBe('https://issuer.example');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        challenge = url.searchParams.get('code_challenge')!;
        expect(callback('/oauth/callback?state=forged&code=bad').status).toBe(400);
        const state = url.searchParams.get('state')!;
        expect(
          callback(
            '/oauth/callback?' +
              new URLSearchParams({ state, code: 'bad', iss: 'https://evil.example/' }),
          ).status,
        ).toBe(400);
        expect(
          callback(
            '/oauth/callback?' + new URLSearchParams({ state, code: 'valid-code', iss: issuer }),
          ).status,
        ).toBe(200);
      },
    });
    expect(token).toBe('account-access');
    expect(tokenCalls).toBe(1);
    expect(network.closed).toHaveBeenCalled();
  });
  it('fails closed on issuer/resource discovery mismatch before opening a login page', async () => {
    const open = vi.fn();
    const fetcher: typeof fetch = async (input) =>
      Response.json(
        String(input).includes('server.example')
          ? { resource: 'https://wrong.example/mcp', authorization_servers: [issuer] }
          : {
              issuer,
              authorization_endpoint: issuer + 'authorize',
              token_endpoint: issuer + 'token',
              response_types_supported: ['code'],
              code_challenge_methods_supported: ['S256'],
            },
      );
    await expect(
      authorizeAccount({ server, issuer, clientId: 'public-linker', open, fetcher }),
    ).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
  });
});
