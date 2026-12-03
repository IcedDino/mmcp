import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SsoAttempt } from '../src/auth/sso.js';
import {
  CallbackSchemeError,
  isAttemptLaunch,
  tokenFromLaunchResponse,
} from '../src/auth/browser-callback.js';

const site = 'https://aulavirtual.uaa.mx';
const token = 'a'.repeat(32);
function callback(attempt: SsoAttempt) {
  const signature = createHash('md5')
    .update(site + attempt.passport)
    .digest('hex');
  return (
    'uaamcp://token=' + Buffer.from(`${signature}:::${token}:::private-unused`).toString('base64')
  );
}
describe('interactive browser callback capture', () => {
  it('accepts only the current attempt and consumes it once', () => {
    const attempt = new SsoAttempt(site);
    const response = { url: attempt.launchUrl(), status: 302, location: callback(attempt) };
    expect(tokenFromLaunchResponse(attempt, response)).toBe(token);
    expect(() => tokenFromLaunchResponse(attempt, response)).toThrow();
  });
  it.each(['https://login.microsoftonline.com/authorize', 'not a URL', site + '/login/index.php'])(
    'ignores unrelated responses',
    (url) => {
      const attempt = new SsoAttempt(site);
      expect(isAttemptLaunch(url, attempt)).toBe(false);
      expect(
        tokenFromLaunchResponse(attempt, { url, status: 302, location: callback(attempt) }),
      ).toBeUndefined();
    },
  );
  it('rejects mismatched origin, passport, service, scheme and duplicate fields', () => {
    const attempt = new SsoAttempt(site);
    for (const url of [
      attempt.launchUrl().replace('aulavirtual.uaa.mx', 'attacker.example'),
      attempt.launchUrl().replace(attempt.passport, 'b'.repeat(64)),
      attempt.launchUrl().replace('moodle_mobile_app', 'other'),
      attempt.launchUrl().replace('urlscheme=uaamcp', 'urlscheme=moodlemobile'),
      attempt.launchUrl() + '&passport=' + attempt.passport,
      attempt.launchUrl() + '&service=moodle_mobile_app',
      attempt.launchUrl() + '&urlscheme=uaamcp',
    ])
      expect(isAttemptLaunch(url, attempt)).toBe(false);
  });
  it.each([
    undefined,
    '/login/index.php',
    'https://login.microsoftonline.com/authorize',
    'login.php?redirect=1',
    '?redirect=1',
    '../login/index.php',
  ])('leaves normal redirects to the browser', (location) => {
    const attempt = new SsoAttempt(site);
    expect(
      tokenFromLaunchResponse(attempt, { url: attempt.launchUrl(), status: 302, location }),
    ).toBeUndefined();
    expect(
      tokenFromLaunchResponse(attempt, {
        url: attempt.launchUrl(),
        status: 200,
        location: callback(attempt),
      }),
    ).toBeUndefined();
  });
  it.each([
    ['moodlemobile://token=do-not-log', 'moodlemobile'],
    ['moodledesktop://token=do-not-log', 'moodledesktop'],
    ['UAAMCP:token=do-not-log', 'uaamcp'],
    ['sensitive-unknown-name://token=do-not-log', 'other-or-malformed'],
    ['invalid://do-not-log', 'other-or-malformed'],
  ])(
    'exposes only a known scheme classification without retaining its payload',
    (location, expected) => {
      const error = new CallbackSchemeError(location!);
      expect(error.returnedScheme).toBe(expected);
      expect(JSON.stringify(error)).not.toContain('do-not-log');
      expect(JSON.stringify(error)).not.toContain('sensitive-unknown-name');
      expect(error.message).not.toContain(location!);
    },
  );
  it('accepts the official mobile callback format for this exact attempt', () => {
    const attempt = new SsoAttempt(site);
    const location = callback(attempt).replace('uaamcp://', 'moodlemobile://');
    expect(
      tokenFromLaunchResponse(attempt, { url: attempt.launchUrl(), status: 302, location }),
    ).toBe(token);
    expect(() =>
      tokenFromLaunchResponse(attempt, { url: attempt.launchUrl(), status: 302, location }),
    ).toThrow();
  });
  it('rejects mobile callbacks with another attempt’s signature', () => {
    const attempt = new SsoAttempt(site);
    const location = callback(new SsoAttempt(site)).replace('uaamcp://', 'moodlemobile://');
    expect(() =>
      tokenFromLaunchResponse(attempt, { url: attempt.launchUrl(), status: 302, location }),
    ).toThrow('Callback validation failed');
  });
  it('ignores a mobile callback from another launch request', () => {
    const attempt = new SsoAttempt(site);
    const location = callback(attempt).replace('uaamcp://', 'moodlemobile://');
    expect(
      tokenFromLaunchResponse(attempt, {
        url: new SsoAttempt(site).launchUrl(),
        status: 302,
        location,
      }),
    ).toBeUndefined();
    expect(
      tokenFromLaunchResponse(attempt, { url: attempt.launchUrl(), status: 302, location }),
    ).toBe(token);
  });
  it('rejects a correctly correlated mobile callback after the attempt expires', () => {
    vi.useFakeTimers();
    try {
      const attempt = new SsoAttempt(site);
      const location = callback(attempt).replace('uaamcp://', 'moodlemobile://');
      vi.advanceTimersByTime(15 * 60_000 + 1);
      expect(() =>
        tokenFromLaunchResponse(attempt, { url: attempt.launchUrl(), status: 302, location }),
      ).toThrow('Start a fresh login.');
    } finally {
      vi.useRealTimers();
    }
  });
  it('stops for unrecognized application schemes', () => {
    const attempt = new SsoAttempt(site);
    expect(() =>
      tokenFromLaunchResponse(attempt, {
        url: attempt.launchUrl(),
        status: 302,
        location: 'otherapp://token=never-import',
      }),
    ).toThrow('different or unsupported callback scheme');
    expect(attempt.consume(callback(attempt))).toBe(token);
  });
  it('rejects oversized and incorrectly signed callbacks', () => {
    const attempt = new SsoAttempt(site);
    expect(() =>
      tokenFromLaunchResponse(attempt, {
        url: attempt.launchUrl(),
        status: 302,
        location: 'uaamcp://' + 'a'.repeat(8192),
      }),
    ).toThrow();
    expect(() =>
      tokenFromLaunchResponse(attempt, {
        url: attempt.launchUrl(),
        status: 302,
        location: callback(new SsoAttempt(site)),
      }),
    ).toThrow();
  });
});
