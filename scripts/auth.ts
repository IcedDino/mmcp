import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { SsoAttempt } from '../src/auth/sso.js';
import { TokenStore } from '../src/auth/store.js';
import { MoodleClient } from '../src/moodle/client.js';
import { siteSchema } from '../src/moodle/schemas.js';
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
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
  if (req.headers.host !== `127.0.0.1:${port}` || req.url !== `/${secret}`) {
    res.writeHead(404).end();
    return;
  }
  if (req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      `<h1>UAA Moodle authentication proof of concept</h1><p>Only continue if UAA permits your personal client to use its mobile service. Complete Microsoft login and 2FA on the official university and Microsoft pages.</p><p><a href="${attempt.launchUrl().replaceAll('&', '&amp;')}" target="_blank" rel="noreferrer">Open official Moodle SSO</a></p><p>After login, the browser attempts uaamcp://token=... . If no handler is installed, copy the callback link from the Moodle launch page or the final redirect Location in your own browser Network panel. Never share it in chat. Do not copy a callback belonging to the official mobile app.</p><form method="post"><label>Callback URL <input name="callback" type="password" required autocomplete="off" size="70"></label><button>Validate and encrypt locally</button></form>`,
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
    const token = attempt.consume(new URLSearchParams(body).get('callback') ?? '');
    const info = await new MoodleClient(site, async () => token).call(
      'core_webservice_get_site_info',
      {},
      siteSchema,
      true,
    );
    await store.write({ token, createdAt: new Date().toISOString() });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(
      `Live token validation succeeded. Encrypted token saved locally. Advertised functions: ${info.data.functions.map((f) => f.name).join(', ')}. Token expiration remains unknown. Close this tab.`,
    );
    server.close();
  } catch {
    res
      .writeHead(400)
      .end(
        'Authentication was not validated. No new token was saved. Restart npm run auth to try again; check UAA permissions if rejected.',
      );
    server.close();
  }
});
let port = 0;
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') {
    port = address.port;
    console.log(`Open locally: http://127.0.0.1:${port}/${secret}`);
  }
});
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
setTimeout(() => server.close(), 15 * 60_000).unref();
