import { mkdir, writeFile, chmod } from 'node:fs/promises';
import type { Browser } from 'playwright-core';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { authorizeAccount, validateServerOrigin } from '../src/auth/link-client.js';
import { readBounded } from '../src/moodle/client.js';

// Local operator bootstrap only: authenticate the owner before enabling remote
// OAuth. No Microsoft/Moodle login or Moodle write is performed by this command.
const metadataSchema = z
  .object({
    issuer: z.string().url(),
    authorization_endpoint: z.string().url(),
    token_endpoint: z.string().url(),
    jwks_uri: z.string().url(),
    response_types_supported: z.array(z.string()),
    code_challenge_methods_supported: z.array(z.string()),
    token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
    authorization_response_iss_parameter_supported: z.boolean().optional(),
  })
  .passthrough();
let browser: Browser | undefined;
let stage = 'configuration';
try {
  delete process.env.DEBUG;
  delete process.env.DEBUG_FILE;
  delete process.env.PWDEBUG;
  const issuer = process.env.MCP_OAUTH_ISSUER;
  const clientId = process.env.MCP_OAUTH_CLIENT_ID;
  const server = validateServerOrigin(
    process.env.MCP_OAUTH_SERVER ?? 'https://uaa-moodle-mcp.onrender.com',
  );
  if (!issuer || !clientId) throw new Error('Missing public OAuth setup values.');
  const expected = new URL(issuer);
  if (
    expected.protocol !== 'https:' ||
    expected.username ||
    expected.password ||
    expected.pathname !== '/' ||
    expected.search ||
    expected.hash
  )
    throw new Error('Invalid issuer.');
  stage = 'public provider discovery';
  const response = await fetch(new URL('.well-known/openid-configuration', issuer), {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Discovery failed.');
  const metadata = metadataSchema.parse(JSON.parse(await readBounded(response, 64 * 1024)));
  if (
    metadata.issuer !== issuer ||
    !metadata.code_challenge_methods_supported.includes('S256') ||
    [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri].some(
      (endpoint) => new URL(endpoint).origin !== expected.origin,
    )
  )
    throw new Error('Discovery did not match the configured provider.');
  stage = 'browser sign-in';
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ channel: 'chrome', headless: false, chromiumSandbox: true });
  const context = await browser.newContext();
  console.log('Sign in or sign up to your MoodleMCP Auth0 account in the Chrome window.');
  console.log(
    'This identifies the server owner. It does not sign in to Microsoft or change Moodle.',
  );
  const token = await authorizeAccount({
    server,
    issuer,
    clientId,
    scopes: 'moodle:read',
    initialDiscovery: {
      authorizationServerUrl: issuer,
      authorizationServerMetadata: metadata,
      resourceMetadata: {
        resource: `${server}/mcp`,
        authorization_servers: [issuer],
        scopes_supported: ['moodle:read'],
      },
    },
    open: async (url) => {
      const page = await context.newPage();
      await page.goto(url.toString(), { waitUntil: 'domcontentloaded' });
    },
  });
  stage = 'access-token verification';
  const { payload } = await jwtVerify(token, createRemoteJWKSet(new URL(metadata.jwks_uri)), {
    issuer,
    audience: `${server}/mcp`,
    algorithms: ['RS256', 'ES256'],
    requiredClaims: ['sub', 'exp', 'iat'],
  });
  if (
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    typeof payload.scope !== 'string' ||
    !payload.scope.split(' ').includes('moodle:read')
  )
    throw new Error('Owner token was not valid for academic reads.');
  stage = 'identity record storage';
  await mkdir('.secrets', { recursive: true, mode: 0o700 });
  await writeFile(
    '.secrets/oauth-owner.json',
    JSON.stringify({
      issuer,
      audience: `${server}/mcp`,
      subject: payload.sub,
      verified_at: new Date().toISOString(),
    }),
    { mode: 0o600 },
  );
  await chmod('.secrets/oauth-owner.json', 0o600);
  console.log(
    'OAuth owner identity verified and saved locally. No access or refresh token was saved.',
  );
} catch {
  console.error(`OAuth owner setup was not validated during ${stage}.`);
  console.error(
    'Check the public OAuth settings, Resource Parameter Compatibility Profile and the linker app’s enabled login connection.',
  );
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
