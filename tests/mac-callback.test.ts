import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, writeFile, access, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  prepareMacCallback,
  validateLoopbackEndpoint,
  CALLBACK_APP_PLIST,
} from '../src/auth/mac-callback.js';
import { callbackFromRequest } from '../src/auth/sso.js';
const endpoint = 'http://127.0.0.1:43210/' + 'a'.repeat(64);
const expiresAt = () => Date.now() / 1000 + 800;
const launchUrl =
  'https://aulavirtual.uaa.mx/admin/tool/mobile/launch.php?service=moodle_mobile_app&urlscheme=uaamcp&passport=' +
  'a'.repeat(64);
describe('native callback boundary', () => {
  it.each([
    launchUrl.replace('https:', 'http:'),
    launchUrl.replace('aulavirtual.uaa.mx', 'attacker.example'),
    launchUrl.replace('/admin/tool/mobile/launch.php', '/other'),
    launchUrl.replace('moodle_mobile_app', 'other'),
    launchUrl.replace('urlscheme=uaamcp', 'urlscheme=moodlemobile'),
    launchUrl + '&confirmed=1',
    launchUrl + '&service=moodle_mobile_app',
    launchUrl + '#fragment',
  ])('rejects unsafe system sign-in configuration', async (launchUrl) => {
    const runner = vi.fn();
    await expect(
      prepareMacCallback({
        endpoint,
        expiresAt: expiresAt(),
        launchUrl,
        platform: 'darwin',
        runner,
      }),
    ).rejects.toThrow();
    expect(runner).not.toHaveBeenCalled();
  });
  it.each([
    'https://example.com/' + 'a'.repeat(64),
    'http://localhost:43210/' + 'a'.repeat(64),
    'http://127.0.0.1:43210/public',
    'http://user:password@127.0.0.1:43210/' + 'a'.repeat(64),
    endpoint + '?redirect=https://example.com',
    endpoint + '#fragment',
  ])('rejects a forwarding destination outside the private helper: %s', (value) => {
    expect(() => validateLoopbackEndpoint(value)).toThrow();
  });
  it('registers only our own URL scheme', () => {
    expect(CALLBACK_APP_PLIST).toContain('<string>uaamcp</string>');
    expect(CALLBACK_APP_PLIST).not.toContain('moodlemobile');
  });
  it('does not run system registration on non-macOS systems', async () => {
    const runner = vi.fn();
    expect(
      (await prepareMacCallback({ endpoint, expiresAt: expiresAt(), platform: 'linux', runner }))
        .available,
    ).toBe(false);
    expect(runner).not.toHaveBeenCalled();
  });
  it('refuses expired or excessively long-lived forwarding configuration', async () => {
    for (const expiresAt of [1, Date.now() / 1000 + 3600])
      await expect(
        prepareMacCallback({ endpoint, expiresAt, platform: 'darwin', runner: vi.fn() }),
      ).rejects.toThrow();
  });
  it('prepares a private app, reuses the compiled receiver and removes forwarding data on cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uaa-native-'));
    try {
      const runner = vi.fn().mockImplementation(async (file: string, args: string[]) => {
        if (file === '/usr/bin/swiftc')
          await writeFile(args[args.length - 1]!, 'compiled-fixture', { mode: 0o700 });
      });
      const first = await prepareMacCallback({
        endpoint,
        launchUrl,
        expiresAt: expiresAt(),
        platform: 'darwin',
        root,
        runner,
      });
      expect(first.available).toBe(true);
      const config = join(
        root,
        '.secrets',
        'UAA Moodle Auth Callback.app',
        'Contents',
        'Resources',
        'loopback.json',
      );
      expect(JSON.parse(await readFile(config, 'utf8'))).toMatchObject({ endpoint, launchUrl });
      expect((await stat(config)).mode & 0o777).toBe(0o600);
      expect(
        runner.mock.calls.some(
          ([file, args]) => String(file).endsWith('lsregister') && args[0] === '-f',
        ),
      ).toBe(true);
      expect(
        runner.mock.calls.some(
          ([file, args]) =>
            String(file).endsWith('/MacOS/callback') && args[0] === '--register-handler',
        ),
      ).toBe(true);
      const second = await prepareMacCallback({
        endpoint,
        expiresAt: expiresAt(),
        platform: 'darwin',
        root,
        runner,
      });
      expect(second.available).toBe(true);
      expect(runner.mock.calls.filter(([file]) => file === '/usr/bin/swiftc')).toHaveLength(1);
      await second.cleanup();
      await expect(access(config)).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('does not erase a newer login attempt during old-attempt cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uaa-native-'));
    try {
      const runner = vi.fn().mockImplementation(async (file: string, args: string[]) => {
        if (file === '/usr/bin/swiftc') await writeFile(args[args.length - 1]!, 'compiled-fixture');
      });
      const first = await prepareMacCallback({
        endpoint,
        expiresAt: expiresAt(),
        platform: 'darwin',
        root,
        runner,
      });
      const nextEndpoint = endpoint.replace('a'.repeat(64), 'b'.repeat(64));
      const second = await prepareMacCallback({
        endpoint: nextEndpoint,
        expiresAt: expiresAt(),
        platform: 'darwin',
        root,
        runner,
      });
      await first.cleanup();
      const config = join(
        root,
        '.secrets',
        'UAA Moodle Auth Callback.app',
        'Contents',
        'Resources',
        'loopback.json',
      );
      expect(JSON.parse(await readFile(config, 'utf8')).endpoint).toBe(nextEndpoint);
      await second.cleanup();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('falls back safely when local registration is unavailable', async () => {
    const runner = vi.fn().mockRejectedValue(new Error('platform denied'));
    expect(
      (await prepareMacCallback({ endpoint, expiresAt: expiresAt(), platform: 'darwin', runner }))
        .available,
    ).toBe(false);
  });
  it('never reports readiness when scheme verification fails and removes forwarding configuration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uaa-native-'));
    const runner = vi.fn().mockImplementation(async (file: string, args: string[]) => {
      if (file === '/usr/bin/swiftc') await writeFile(args[args.length - 1]!, 'compiled-fixture');
      if (args[0] === '--register-handler') throw new Error('unregistered');
    });
    try {
      const result = await prepareMacCallback({
        endpoint,
        expiresAt: expiresAt(),
        platform: 'darwin',
        root,
        runner,
      });
      expect(result.available).toBe(false);
      expect(result.reason).toBe('macOS URL scheme registration');
      expect(runner.mock.calls.some(([file]) => file === '/usr/bin/open')).toBe(false);
      await expect(
        access(
          join(
            root,
            '.secrets',
            'UAA Moodle Auth Callback.app',
            'Contents',
            'Resources',
            'loopback.json',
          ),
        ),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('preserves base64 punctuation from the native JSON callback and manual form', () => {
    const callback = 'uaamcp://token=ab+c/def==';
    expect(callbackFromRequest(JSON.stringify({ callback }), 'application/json')).toBe(callback);
    expect(
      callbackFromRequest(
        new URLSearchParams({ callback }).toString(),
        'application/x-www-form-urlencoded',
      ),
    ).toBe(callback);
    expect(() => callbackFromRequest('{"callback":123}', 'application/json')).toThrow();
  });
});
