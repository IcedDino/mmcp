import type { Browser } from 'playwright-core';
import { SsoAttempt } from '../src/auth/sso.js';
import {
  CallbackSchemeError,
  isAttemptLaunch,
  tokenFromLaunchResponse,
} from '../src/auth/browser-callback.js';
import { TokenStore } from '../src/auth/store.js';
import { MoodleClient } from '../src/moodle/client.js';
import { siteSchema } from '../src/moodle/schemas.js';
import { AppError } from '../src/moodle/errors.js';
import { parseArgs } from 'node:util';
import {
  authorizeAccount,
  checkAccountLinking,
  linkMoodleToken,
  validateServerOrigin,
} from '../src/auth/link-client.js';

// Local, interactive authentication only. No password entry, form inspection,
// request bodies, browser cookies, screenshots, HAR, tracing or session export.
const site = process.env.MOODLE_URL ?? 'https://aulavirtual.uaa.mx';
const key = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY ?? '', 'base64');
const args = parseArgs({ options: { server: { type: 'string' } }, strict: true }).values;
const remoteServer = args.server ? validateServerOrigin(args.server) : undefined;
if (site !== 'https://aulavirtual.uaa.mx' || (!remoteServer && key.length !== 32))
  throw new Error('Configure the UAA URL and TOKEN_ENCRYPTION_KEY in .env first.');

let browser: Browser | undefined;
let stage = 'browser launch';
try {
  // Disable optional driver/protocol dumps before loading the browser driver.
  // Such dumps could include authentication payloads from the browser process.
  delete process.env.DEBUG;
  delete process.env.DEBUG_FILE;
  delete process.env.PWDEBUG;
  const { chromium } = await import('playwright-core');
  const store = remoteServer
    ? undefined
    : new TokenStore(process.env.TOKEN_FILE ?? '.secrets/moodle.enc', key);
  console.log('Opening a separate Google Chrome window for official UAA authentication.');
  console.log(
    'Complete Microsoft sign-in and 2FA yourself. Do not send credentials or URLs in chat.',
  );
  browser = await chromium.launch({ channel: 'chrome', headless: false, chromiumSandbox: true });
  // Non-persistent context. No existing user profile or session is read/imported.
  const context = await browser.newContext();
  let accountAccessToken: string | undefined;
  if (remoteServer) {
    stage = 'account authorization';
    const issuer = process.env.MCP_OAUTH_ISSUER,
      clientId = process.env.MCP_OAUTH_CLIENT_ID;
    if (!issuer || !clientId) {
      console.error('Remote linking requires MCP_OAUTH_ISSUER and the public MCP_OAUTH_CLIENT_ID.');
      throw new Error('Configure the account-linker OAuth issuer and public client ID.');
    }
    console.log('Sign in to your MCP account first. The Moodle sign-in window opens afterward.');
    accountAccessToken = await authorizeAccount({
      server: remoteServer,
      issuer,
      clientId,
      open: async (url) => {
        const page = await context.newPage();
        await page.goto(url.toString(), { waitUntil: 'domcontentloaded' });
      },
    });
    stage = 'account-link availability';
    await checkAccountLinking(remoteServer, accountAccessToken);
  }
  const attempt = new SsoAttempt(site);
  stage = 'interactive sign-in';
  let settled = false;
  let complete!: (token: string) => void;
  let fail!: (error: Error) => void;
  const result = new Promise<string>((resolve, reject) => {
    complete = (token) => {
      if (!settled) {
        settled = true;
        resolve(token);
      }
    };
    fail = (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };
  });
  // Attach before opening any login page. Only our exact UAA response's Location
  // header is read; Microsoft headers and request bodies are never inspected.
  context.on('response', (response) => {
    if (settled || !isAttemptLaunch(response.url(), attempt)) return;
    void (async () => {
      const token = tokenFromLaunchResponse(attempt, {
        url: response.url(),
        status: response.status(),
        location: await response.headerValue('location'),
      });
      if (token) complete(token);
    })().catch((error: unknown) =>
      fail(error instanceof AppError ? error : new Error('Moodle callback capture failed.')),
    );
  });
  browser.on('disconnected', () => fail(new Error('Authentication browser closed.')));
  const cancel = () => fail(new Error('Authentication cancelled.'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const timer = setTimeout(() => fail(new Error('Authentication attempt expired.')), 15 * 60_000);
  timer.unref();
  // Handle cancellation/expiry immediately, including during initial page setup.
  void result.catch(() => {});
  try {
    const controls = await context.newPage();
    const escapeUrl = (url: string) => url.replaceAll('&', '&amp;');
    await controls.setContent(`<h1>UAA Moodle sign-in</h1>
      <p>Sign in and complete Microsoft 2FA in the Moodle tab. This window closes after live token validation.</p>
      <p>If a Moodle theme error appears after signing in, click <a href="${escapeUrl(attempt.launchUrl(false))}" target="_blank" rel="noreferrer">Continue with the signed-in Moodle session</a>.</p>
      <p>University service permissions and Microsoft policies still apply. If access is denied, stop and contact UAA.</p>`);
    const login = await context.newPage();
    console.log(
      'Watching only this attempt’s UAA launch response. Waiting for your sign-in (15 minutes maximum).',
    );
    // A custom-protocol redirect can make goto reject even though its response
    // header has been received. Capture is handled above; never log raw errors.
    void login.goto(attempt.launchUrl(), { timeout: 0 }).catch(() => {});
    const token = await result;
    stage = 'Moodle token validation';
    console.log('Received this attempt’s Moodle callback. Validating with Moodle...');
    const info = await new MoodleClient(site, async () => token).call(
      'core_webservice_get_site_info',
      {},
      siteSchema,
      true,
    );
    stage = remoteServer ? 'encrypted account linking' : 'encrypted token storage';
    if (remoteServer && accountAccessToken) {
      await linkMoodleToken(remoteServer, accountAccessToken, token);
      console.log(
        'Live Moodle token validation succeeded. Token linked and encrypted for your server account.',
      );
    } else {
      await store!.write({ token, createdAt: new Date().toISOString() });
      console.log('Live Moodle token validation succeeded. Token saved encrypted locally.');
    }
    console.log(`Moodle advertises ${info.data.functions.length} web-service functions.`);
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
} catch (error) {
  // Never print browser errors, URLs, upstream bodies or arbitrary messages.
  console.error('Authentication was not validated. No new token was saved.');
  if (error instanceof AppError && error.code === 'AUTH_REQUIRED')
    console.error('Moodle rejected the token or its permissions.');
  else if (error instanceof CallbackSchemeError) {
    console.error(
      `Requested callback scheme: uaamcp. Returned callback scheme: ${error.returnedScheme}.`,
    );
    console.error(
      'The return address was not accepted. No token was imported and no other app scheme was registered.',
    );
  } else if (error instanceof AppError && ['SSO_INVALID', 'SSO_EXPIRED'].includes(error.code))
    console.error('The Moodle callback did not match this attempt or the attempt expired.');
  else
    console.error(
      `Stopped during ${stage}. Check browser availability, sign-in policy or service permissions.`,
    );
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
