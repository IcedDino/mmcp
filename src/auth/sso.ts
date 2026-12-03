import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from '../moodle/errors.js';
export function callbackFromRequest(body: string, contentType?: string) {
  if (contentType?.split(';')[0] === 'application/json') {
    const value: unknown = JSON.parse(body);
    if (
      !value ||
      typeof value !== 'object' ||
      !('callback' in value) ||
      typeof value.callback !== 'string'
    )
      throw new AppError('SSO_INVALID', 'Invalid callback payload.');
    return value.callback;
  }
  return new URLSearchParams(body).get('callback') ?? '';
}
export class SsoAttempt {
  readonly passport = randomBytes(32).toString('hex');
  private used = false;
  private created = Date.now();
  constructor(private site: string) {}
  launchUrl(directSso = true) {
    const url = new URL('admin/tool/mobile/launch.php', `${this.site}/`);
    url.search = new URLSearchParams({
      service: 'moodle_mobile_app',
      passport: this.passport,
      urlscheme: 'uaamcp',
    }).toString();
    if (directSso) url.searchParams.set('oauthsso', '1');
    return url.toString();
  }
  consume(callback: string, expectedScheme: 'uaamcp' | 'moodlemobile' = 'uaamcp') {
    if (this.used || Date.now() - this.created > 15 * 60_000)
      throw new AppError('SSO_EXPIRED', 'Start a fresh login.');
    this.used = true;
    const match = /^(uaamcp|moodlemobile):\/\/token=([A-Za-z0-9+/=]+)$/.exec(callback.trim());
    if (!match?.[2] || match[1] !== expectedScheme)
      throw new AppError('SSO_INVALID', 'Expected the selected callback format from this login.');
    const [signature, token] = Buffer.from(match[2], 'base64').toString().split(':::');
    const expected = createHash('md5')
      .update(this.site + this.passport)
      .digest('hex');
    if (
      !signature ||
      !/^[a-f0-9]{32}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ||
      !token ||
      !/^[a-f0-9]{32}$/i.test(token)
    )
      throw new AppError('SSO_INVALID', 'Callback validation failed.');
    return token; // Deliberately discard Moodle private token: browser auto-login is unnecessary.
  }
}
