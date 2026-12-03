import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, rm, readdir, copyFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { AccountCredentials, accountClientFactory } from '../src/auth/accounts.js';
import { createIdentityVerifier } from '../src/auth/access.js';
import { loadConfig } from '../src/config/index.js';
import { siteSchema, courseSchema } from '../src/moodle/schemas.js';
import { z } from 'zod';
import { validateServerOrigin, linkMoodleToken } from '../src/auth/link-client.js';
const alice = { issuer: 'https://issuer.example/', subject: 'alice', scopes: ['moodle:read'] };
const bob = { ...alice, subject: '../../bob' };
describe('isolated account credentials', () => {
  it('encrypts per identity and never falls back to another user’s credential', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uaa-accounts-'));
    try {
      const store = new AccountCredentials(root, randomBytes(32));
      await store.write(alice, { token: 'a'.repeat(32), createdAt: 'now' });
      await expect(store.read(bob)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      await expect(
        store.read({ ...alice, issuer: 'https://other.example/' }),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      await store.write(bob, { token: 'b'.repeat(32), createdAt: 'now' });
      expect((await store.read(alice)).token).toBe('a'.repeat(32));
      expect((await store.read(bob)).token).toBe('b'.repeat(32));
      const names = await readdir(root);
      expect(names).toHaveLength(2);
      expect(names.every((n) => /^[a-f0-9]{64}\.enc$/.test(n))).toBe(true);
      for (const name of names) {
        expect((await stat(join(root, name))).mode & 0o777).toBe(0o600);
        expect(await readFile(join(root, name), 'utf8')).not.toContain('a'.repeat(32));
      }
      await store.remove(alice);
      await expect(store.read(alice)).rejects.toThrow();
      expect((await store.read(bob)).token).toBe('b'.repeat(32));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('rejects encrypted records swapped between identities', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uaa-accounts-'));
    try {
      const store = new AccountCredentials(root, randomBytes(32));
      await store.write(alice, { token: 'a'.repeat(32), createdAt: 'now' });
      await copyFile(
        join(root, store.identityKey(alice) + '.enc'),
        join(root, store.identityKey(bob) + '.enc'),
      );
      await expect(store.read(bob)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('keeps user API clients, discovery and cached course data separate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uaa-accounts-'));
    try {
      const store = new AccountCredentials(root, randomBytes(32));
      await store.write(alice, { token: 'a'.repeat(32), createdAt: 'now' });
      await store.write(bob, { token: 'b'.repeat(32), createdAt: 'now' });
      const source: typeof fetch = async (_url, init) => {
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
      const factory = accountClientFactory(store, 'https://aulavirtual.uaa.mx', source);
      const a = factory(alice),
        b = factory(bob);
      expect(a).not.toBe(b);
      expect(factory(alice)).toBe(a);
      expect((await a.call('core_webservice_get_site_info', {}, siteSchema)).data.userid).toBe(1);
      expect((await b.call('core_webservice_get_site_info', {}, siteSchema)).data.userid).toBe(2);
      expect(
        (await a.call('core_enrol_get_users_courses', { userid: 1 }, z.array(courseSchema)))
          .data[0]!.id,
      ).toBe(11);
      expect(
        (await b.call('core_enrol_get_users_courses', { userid: 2 }, z.array(courseSchema)))
          .data[0]!.id,
      ).toBe(22);
      await store.remove(alice);
      await expect(
        a.call('core_enrol_get_users_courses', { userid: 1 }, z.array(courseSchema)),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
describe('OAuth account identity', () => {
  it('requires explicit isolated multi-user configuration', () => {
    const env = {
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      MCP_API_KEY: 'x'.repeat(48),
    };
    expect(() => loadConfig({ ...env, MULTI_USER: 'true' })).toThrow();
    const oauth = {
      ...env,
      AUTH_MODE: 'oauth',
      OAUTH_ISSUER: alice.issuer,
      OAUTH_JWKS_URL: alice.issuer + 'keys',
      OAUTH_AUDIENCE: 'https://server.example/mcp',
      MULTI_USER: 'true',
    };
    expect(() => loadConfig(oauth)).toThrow('TOKEN_DIRECTORY');
    expect(loadConfig({ ...oauth, TOKEN_DIRECTORY: '/data/tokens' }).MULTI_USER).toBe(true);
    expect(() => loadConfig({ ...oauth, MULTI_USER: 'false' })).toThrow('single-user subject');
  });
  it('extracts verified per-user identities/scopes and retains issuer/audience checks', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
    const config = loadConfig({
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      AUTH_MODE: 'oauth',
      OAUTH_ISSUER: alice.issuer,
      OAUTH_JWKS_URL: alice.issuer + 'keys',
      OAUTH_AUDIENCE: 'https://server.example/mcp',
      MULTI_USER: 'true',
      TOKEN_DIRECTORY: '/data/tokens',
    });
    const verify = createIdentityVerifier(config, async () => Response.json({ keys: [jwk] }));
    const jwt = (sub: string, scope: string, aud = config.OAUTH_AUDIENCE) =>
      new SignJWT({ sub, scope, iss: alice.issuer, aud })
        .setIssuedAt()
        .setExpirationTime('5m')
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .sign(privateKey);
    expect(await verify('Bearer ' + (await jwt('alice', 'moodle:read')))).toEqual(alice);
    expect(await verify('Bearer ' + (await jwt('bob', 'moodle:read moodle:write')))).toMatchObject({
      subject: 'bob',
      scopes: ['moodle:read', 'moodle:write'],
    });
    expect(
      await verify('Bearer ' + (await jwt('alice', 'moodle:read', 'https://other.example'))),
    ).toBeUndefined();
    expect(await verify('Bearer invalid')).toBeUndefined();
  });
});
describe('remote account linking', () => {
  it.each([
    'http://server.example',
    'https://user:secret@server.example',
    'https://server.example/path',
    'https://server.example/?token=secret',
    'https://server.example/#secret',
  ])('requires a canonical HTTPS server origin', (url) =>
    expect(() => validateServerOrigin(url)).toThrow(),
  );
  it('sends Moodle credentials only to the protected HTTPS account route, never a URL', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json({ linked: true });
    };
    await linkMoodleToken('https://server.example', 'oauth-access', 'a'.repeat(32), fetcher);
    expect(calls[0]!.url).toBe('https://server.example/account/moodle-token');
    expect(calls[0]!.url).not.toContain('a'.repeat(32));
    expect(calls[0]!.init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer oauth-access' },
    });
  });
  it('rejects an unconfirmed account link', async () => {
    await expect(
      linkMoodleToken('https://server.example', 'oauth-access', 'a'.repeat(32), async () =>
        Response.json({ linked: false }),
      ),
    ).rejects.toThrow('confirm');
  });
});
