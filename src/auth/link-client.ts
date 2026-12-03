import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthTokens,
  OAuthClientInformationMixed,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { readBounded } from '../moodle/client.js';

export function validateServerOrigin(raw: string): string {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Use the bare HTTPS origin of your MCP server.');
  return url.origin;
}
/** Public-client PKCE. Credentials and protocol payloads remain in memory only. */
export async function authorizeAccount(options: {
  server: string;
  issuer: string;
  clientId: string;
  open: (url: URL) => Promise<void>;
  port?: number;
  fetcher?: typeof fetch;
  initialDiscovery?: OAuthDiscoveryState;
  scopes?: string;
}): Promise<string> {
  const server = validateServerOrigin(options.server);
  const issuer = new URL(options.issuer);
  if (
    issuer.protocol !== 'https:' ||
    issuer.username ||
    issuer.password ||
    issuer.search ||
    issuer.hash
  )
    throw new Error('Configure the trusted HTTPS OAuth issuer.');
  const port = options.port ?? 8766;
  const scopes = options.scopes ?? 'moodle:read moodle:link';
  let discovery: OAuthDiscoveryState | undefined;
  const abort = new AbortController();
  const state = randomBytes(32).toString('hex');
  let verifier = '';
  let tokens: OAuthTokens | undefined;
  let information: OAuthClientInformationMixed = {
    client_id: options.clientId,
    token_endpoint_auth_method: 'none',
    issuer: options.issuer,
  };
  let resolveCode!: (value: string) => void, rejectCode!: (error: Error) => void;
  const code = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  void code.catch(() => {});
  const callback = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    if (req.headers.host !== `127.0.0.1:${port}` || req.method !== 'GET') {
      res.writeHead(400).end('Invalid callback.');
      return;
    }
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (
      url.pathname !== '/oauth/callback' ||
      url.searchParams.getAll('state').length !== 1 ||
      url.searchParams.get('state') !== state ||
      (url.searchParams.has('iss') && url.searchParams.get('iss') !== options.issuer) ||
      (discovery?.authorizationServerMetadata &&
        'authorization_response_iss_parameter_supported' in discovery.authorizationServerMetadata &&
        discovery.authorizationServerMetadata.authorization_response_iss_parameter_supported ===
          true &&
        url.searchParams.get('iss') !== options.issuer)
    ) {
      res.writeHead(400).end('Invalid callback.');
      return;
    }
    const value = url.searchParams.get('code');
    if (
      url.searchParams.has('error') ||
      !value ||
      value.length > 4096 ||
      url.searchParams.getAll('code').length !== 1
    ) {
      res.writeHead(400).end('Sign-in was not completed.');
      rejectCode(new Error('Account authorization was not completed.'));
      return;
    }
    res.end('Account sign-in received. Return to the Moodle sign-in window.');
    resolveCode(value);
  });
  const provider: OAuthClientProvider = {
    redirectUrl: `http://127.0.0.1:${port}/oauth/callback`,
    clientMetadata: {
      client_name: 'UAA Moodle account linker',
      redirect_uris: [`http://127.0.0.1:${port}/oauth/callback`],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: scopes,
    },
    state: () => state,
    clientInformation: () => information,
    saveClientInformation: (value) => {
      information = value;
    },
    tokens: () => tokens,
    saveTokens: (value) => {
      tokens = value;
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    discoveryState: () => discovery,
    saveDiscoveryState: (value) => {
      if (
        value.authorizationServerMetadata?.issuer !== options.issuer ||
        value.resourceMetadata?.resource !== `${server}/mcp`
      )
        throw new Error('OAuth discovery does not match the configured issuer and resource.');
      for (const endpoint of [
        value.authorizationServerMetadata.authorization_endpoint,
        value.authorizationServerMetadata.token_endpoint,
      ])
        if (!endpoint || new URL(endpoint).origin !== issuer.origin)
          throw new Error('OAuth endpoint does not match the configured issuer.');
      discovery = value;
    },
    redirectToAuthorization: async (url) => {
      if (
        url.origin !== issuer.origin ||
        url.searchParams.get('state') !== state ||
        url.searchParams.get('code_challenge_method') !== 'S256' ||
        url.searchParams.get('client_id') !== options.clientId
      )
        throw new Error('OAuth authorization request was not valid for this client.');
      await options.open(url);
    },
  };
  const cancel = () => {
    abort.abort();
    rejectCode(new Error('Account authorization cancelled.'));
  };
  const timer = setTimeout(cancel, 5 * 60_000);
  timer.unref();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  callback.requestTimeout = 10_000;
  callback.headersTimeout = 5_000;
  const fetcher: typeof fetch = (input, init) =>
    (options.fetcher ?? fetch)(input, {
      ...init,
      signal: AbortSignal.any([
        abort.signal,
        AbortSignal.timeout(20_000),
        ...(init?.signal ? [init.signal] : []),
      ]),
    });
  try {
    // Operator bootstrap can pin public discovery before the protected resource
    // is switched from bearer mode. The same issuer/resource checks still run.
    if (options.initialDiscovery) await provider.saveDiscoveryState!(options.initialDiscovery);
    await new Promise<void>((resolve, reject) => {
      callback.once('error', reject);
      callback.listen(port, '127.0.0.1', resolve);
    });
    const result = await auth(provider, {
      serverUrl: `${server}/mcp`,
      scope: scopes,
      fetchFn: fetcher,
    });
    if (result === 'REDIRECT')
      await auth(provider, {
        serverUrl: `${server}/mcp`,
        authorizationCode: await code,
        scope: scopes,
        fetchFn: fetcher,
      });
    if (!tokens?.access_token) throw new Error('Account authorization returned no access token.');
    return tokens.access_token;
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    callback.closeAllConnections();
    await new Promise<void>((resolve) => callback.close(() => resolve()));
  }
}
export async function linkMoodleToken(
  server: string,
  accessToken: string,
  moodleToken: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const base = validateServerOrigin(server);
  const response = await fetcher(`${base}/account/moodle-token`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: moodleToken }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Server did not validate the account link.');
  }
  const result: unknown = JSON.parse(await readBounded(response, 2048));
  if (!result || typeof result !== 'object' || !('linked' in result) || result.linked !== true)
    throw new Error('Server did not confirm the account link.');
}
export async function checkAccountLinking(
  server: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const response = await fetcher(`${validateServerOrigin(server)}/account/moodle-token`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Server account linking is not available.');
  }
  const result: unknown = JSON.parse(await readBounded(response, 2048));
  if (!result || typeof result !== 'object' || !('can_link' in result) || result.can_link !== true)
    throw new Error('Server account linking is not available.');
}
