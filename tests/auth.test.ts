import { describe, it, expect } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SsoAttempt } from '../src/auth/sso.js';
import { TokenStore } from '../src/auth/store.js';
import { loadConfig } from '../src/config/index.js';
import { createAccessVerifier } from '../src/auth/access.js';
const site = 'https://aulavirtual.uaa.mx',
  token = 'a'.repeat(32);
describe('SSO proof of concept', () => {
  it('can resume the supported launch flow without forcing another OAuth login', () => {
    const attempt = new SsoAttempt(site);
    const direct = new URL(attempt.launchUrl());
    const resumed = new URL(attempt.launchUrl(false));
    expect(direct.searchParams.get('oauthsso')).toBe('1');
    expect(resumed.searchParams.has('oauthsso')).toBe(false);
    expect(resumed.origin).toBe(site);
    expect(resumed.pathname).toBe('/admin/tool/mobile/launch.php');
    expect(resumed.searchParams.get('service')).toBe('moodle_mobile_app');
    expect(resumed.searchParams.get('urlscheme')).toBe('uaamcp');
    expect(resumed.searchParams.get('passport')).toBe(direct.searchParams.get('passport'));
  });
  it('validates site/passport and consumes callback once', () => {
    const a = new SsoAttempt(site);
    const sig = createHash('md5')
      .update(site + a.passport)
      .digest('hex');
    const url =
      'uaamcp://token=' + Buffer.from(sig + ':::' + token + ':::private-secret').toString('base64');
    expect(a.launchUrl()).toContain('urlscheme=uaamcp');
    expect(a.consume(url)).toBe(token);
    expect(() => a.consume(url)).toThrow();
  });
  it.each(['moodlemobile://token=YQ==', 'uaamcp://token=YQ==', 'https://example.com'])(
    'rejects unrelated callback %s',
    (url) => expect(() => new SsoAttempt(site).consume(url)).toThrow(),
  );
  it('accepts the mobile callback scheme only when explicitly selected by the browser capture', () => {
    const attempt = new SsoAttempt(site);
    const signature = createHash('md5')
      .update(site + attempt.passport)
      .digest('hex');
    const callback =
      'moodlemobile://token=' + Buffer.from(`${signature}:::${token}`).toString('base64');
    expect(attempt.consume(callback, 'moodlemobile')).toBe(token);
    const other = new SsoAttempt(site);
    expect(() => other.consume(callback)).toThrow();
  });
});
describe('encrypted token storage', () => {
  it('encrypts, reads, detects tampering and deletes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uaa-'));
    try {
      const file = join(dir, 'token');
      const key = randomBytes(32);
      const store = new TokenStore(file, key);
      await store.write({ token, createdAt: new Date().toISOString() });
      expect((await readFile(file)).includes(token)).toBe(false);
      expect((await store.read()).token).toBe(token);
      await expect(new TokenStore(file, randomBytes(32)).read()).rejects.toMatchObject({
        code: 'AUTH_REQUIRED',
      });
      await store.remove();
      await expect(store.read()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('detects known expiry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uaa-'));
    try {
      const store = new TokenStore(join(dir, 'token'), randomBytes(32));
      await store.write({ token, createdAt: 'now', expiresAt: 1 });
      await expect(store.read()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
describe('endpoint credentials', () => {
  const env = {
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    MCP_API_KEY: 'x'.repeat(48),
  };
  it('requires authentication configuration', () =>
    expect(() => loadConfig({ TOKEN_ENCRYPTION_KEY: env.TOKEN_ENCRYPTION_KEY })).toThrow());
  it('compares bearer credentials', async () => {
    const verify = createAccessVerifier(loadConfig(env));
    expect(await verify(undefined)).toBe(false);
    expect(await verify('Bearer wrong')).toBe(false);
    expect(await verify('Bearer ' + env.MCP_API_KEY)).toBe(true);
  });
  it('requires HTTPS in production', () =>
    expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow());
});
it('can load a Railway encrypted-blob secret without a persistent volume', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'uaa-'));
  try {
    const file = join(dir, 'token');
    const key = randomBytes(32);
    const store = new TokenStore(file, key);
    await store.write({ token, createdAt: new Date().toISOString() });
    const blob = (await readFile(file)).toString('base64');
    await store.remove();
    expect((await new TokenStore(file, key, blob).read()).token).toBe(token);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
