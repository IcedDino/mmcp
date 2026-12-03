import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { SsoAttempt, callbackFromRequest } from '../src/auth/sso.js';
import { TokenStore } from '../src/auth/store.js';
import { MoodleClient } from '../src/moodle/client.js';
import { siteSchema } from '../src/moodle/schemas.js';
import { prepareMacCallback } from '../src/auth/mac-callback.js';
import { tokenFromForm } from '../src/auth/manual-token.js';
// Local-only proof of concept: no remote route accepts Moodle tokens or Microsoft credentials.
const site = process.env.MOODLE_URL ?? 'https://aulavirtual.uaa.mx';
if (site !== 'https://aulavirtual.uaa.mx')
  throw new Error('This proof of concept is scoped to the researched UAA origin.');
const key = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY ?? '', 'base64');
if (key.length !== 32) throw new Error('Set TOKEN_ENCRYPTION_KEY in .env before starting.');
const attempt = new SsoAttempt(site);
const secret = randomBytes(32).toString('hex');
const store = new TokenStore(process.env.TOKEN_FILE ?? '.secrets/moodle.enc', key);
let consumed = false;
let automaticCallbackReady = false;
let cleanupCallback = async () => {};
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
  const pagePath = `/${secret}`;
  const launchExistingPath = `${pagePath}/launch-existing`;
  const launchSsoPath = `${pagePath}/launch-sso`;
  const tokenImportPath = `${pagePath}/import-token`;
  if (
    req.headers.host !== `127.0.0.1:${port}` ||
    ![pagePath, launchExistingPath, launchSsoPath, tokenImportPath].includes(req.url ?? '')
  ) {
    res.writeHead(404).end();
    return;
  }
  if (req.url === launchExistingPath || req.url === launchSsoPath) {
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    const directSso = req.url === launchSsoPath;
    console.log(
      directSso
        ? 'Browser requested Moodle SSO launch. Redirecting to the official UAA endpoint.'
        : 'Browser requested Moodle existing-session launch. Redirecting to the official UAA endpoint.',
    );
    res.writeHead(302, { Location: attempt.launchUrl(directSso) }).end();
    return;
  }
  if (req.url === tokenImportPath && req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  if (req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      `<h1>UAA Moodle authentication</h1><p>Only continue if UAA permits your personal client to use its mobile service. Complete Microsoft login and 2FA on the official university and Microsoft pages.</p><p>${automaticCallbackReady ? 'Automatic callback receiver is ready. When your browser asks to open UAA Moodle Auth Callback, allow it. The helper validates your token with Moodle and saves it encrypted locally.' : 'Automatic callback receiver is unavailable. Manual callback capture is available below.'}</p><p><a href="uaamcp://login">Sign in with the macOS system browser</a>. Use this if Safari rejects the return address. Complete Microsoft sign-in and 2FA normally in the system authentication window; its browser session may require a fresh login.</p><p><a href="uaamcp://check">Test local callback app (no Moodle sign-in)</a>. This should show a message saying the callback app opened successfully. If Safari reports an invalid address here, the local macOS handler is not ready; check the Terminal running npm run auth before trying Moodle again.</p><p><a href="${launchSsoPath}" rel="noreferrer">Open official Moodle SSO</a></p><p>If you have signed in to Moodle in this browser, including when a Moodle theme error appeared after sign-in, try <a href="${launchExistingPath}" rel="noreferrer">Continue with existing Moodle session</a>. Moodle still checks your login and service permissions. This cannot repair a university theme error if that error also blocks the token endpoint.</p><details><summary>Import a permitted Moodle security key</summary><p>If UAA grants your account a Web service or Mobile web services key on https://aulavirtual.uaa.mx/user/managetoken.php and permits your personal client, enter that key here. Do not use an RSS key or extract credentials from another app. This local form validates the key with Moodle before saving it encrypted. Never send it in chat.</p><form method="post" action="${tokenImportPath}"><label>Web-service security key <input name="token" type="password" required autocomplete="off" spellcheck="false" minlength="32" maxlength="32" pattern="[a-fA-F0-9]{32}"></label><button>Validate key and encrypt locally</button></form></details><details><summary>Manual callback capture</summary><p>For redirect diagnostics, open Web Inspector on this local page first, select Network and enable Preserve Log, then click Continue with existing Moodle session above. The link stays in this tab so the inspector records the navigation. Inspecting or reloading a failed about:blank tab cannot recover earlier redirects.</p><p>After login, Moodle redirects to uaamcp://token=... . Without the local receiver your browser may report an invalid address or unknown protocol. Copy the callback link from the Moodle launch page or its final redirect Location header in your own browser Network panel. Paste only that uaamcp callback below, not the HTTPS launch request. Never share it in chat or copy a callback belonging to the official mobile app.</p><form method="post"><label>Callback URL <input name="callback" type="password" required autocomplete="off" size="70"></label><button>Validate and encrypt locally</button></form></details>`,
    );
    return;
  }
  if (req.method !== 'POST' || req.headers.origin !== `http://127.0.0.1:${port}` || consumed) {
    res.writeHead(403).end();
    return;
  }
  consumed = true;
  try {
    let body = '';
    for await (const chunk of req) {
      body += String(chunk);
      if (body.length > 8192) throw new Error('Too large');
    }
    const token =
      req.url === tokenImportPath
        ? tokenFromForm(body, req.headers['content-type'])
        : attempt.consume(callbackFromRequest(body, req.headers['content-type']));
    const info = await new MoodleClient(site, async () => token).call(
      'core_webservice_get_site_info',
      {},
      siteSchema,
      true,
    );
    await store.write({ token, createdAt: new Date().toISOString() });
    console.log('Live Moodle token validation succeeded. Token saved encrypted locally.');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(
      `Live token validation succeeded. Encrypted token saved locally. Advertised functions: ${info.data.functions.map((f) => f.name).join(', ')}. Token expiration remains unknown. Close this tab.`,
    );
    server.close();
  } catch {
    console.log(
      'Moodle authentication was not validated. No new token was saved; start a fresh attempt.',
    );
    res
      .writeHead(400)
      .end(
        'Authentication was not validated. No new token was saved. Restart npm run auth to try again; check UAA permissions if rejected.',
      );
    server.close();
  }
});
let port = 0;
server.listen(0, '127.0.0.1', async () => {
  const address = server.address();
  if (address && typeof address !== 'string') {
    port = address.port;
    console.log('Preparing local authentication callback receiver...');
    const callback = await prepareMacCallback({
      endpoint: `http://127.0.0.1:${port}/${secret}`,
      expiresAt: Date.now() / 1000 + 900,
      launchUrl: attempt.launchUrl(false),
    });
    automaticCallbackReady = callback.available;
    cleanupCallback = callback.cleanup;
    if (!server.listening) {
      await cleanupCallback();
      return;
    }
    console.log(
      automaticCallbackReady
        ? 'Automatic uaamcp callback is ready. Allow your browser to open UAA Moodle Auth Callback when prompted.'
        : 'Automatic callback unavailable. Manual callback capture remains available on the local page.',
    );
    if (callback.reason) console.log(`Callback setup stopped at: ${callback.reason}.`);
    console.log(`Open locally: http://127.0.0.1:${port}/${secret}`);
  }
});
server.on('close', () => {
  void cleanupCallback();
});
process.once('SIGINT', () => server.close());
process.once('SIGTERM', () => server.close());
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
setTimeout(() => server.close(), 15 * 60_000).unref();
