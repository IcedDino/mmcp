import { SsoAttempt } from './sso.js';
import { AppError } from '../moodle/errors.js';

const site = 'https://aulavirtual.uaa.mx';

export class CallbackSchemeError extends AppError {
  readonly returnedScheme: 'moodlemobile' | 'moodledesktop' | 'uaamcp' | 'other-or-malformed';
  constructor(location: string) {
    super(
      'SSO_SCHEME_UNSUPPORTED',
      'Moodle returned a different or unsupported callback scheme. No token was imported.',
    );
    // Report known public scheme names only. Never retain or reflect arbitrary
    // server text, payloads, tokens, URLs or an unknown scheme string.
    const prefix = /^([a-z][a-z0-9+.-]*):/i.exec(location)?.[1]?.toLowerCase();
    this.returnedScheme =
      prefix === 'moodlemobile' || prefix === 'moodledesktop' || prefix === 'uaamcp'
        ? prefix
        : 'other-or-malformed';
  }
}

/** Match only this client's launch attempt, never Microsoft login requests. */
export function isAttemptLaunch(url: string, attempt: SsoAttempt): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === site &&
      parsed.pathname === '/admin/tool/mobile/launch.php' &&
      parsed.searchParams.getAll('passport').length === 1 &&
      parsed.searchParams.get('passport') === attempt.passport &&
      parsed.searchParams.getAll('service').length === 1 &&
      parsed.searchParams.get('service') === 'moodle_mobile_app' &&
      parsed.searchParams.getAll('urlscheme').length === 1 &&
      parsed.searchParams.get('urlscheme') === 'uaamcp'
    );
  } catch {
    return false;
  }
}

/** Read only the Location of an exact-match response, with no URL/token logging. */
export function tokenFromLaunchResponse(
  attempt: SsoAttempt,
  response: { url: string; status: number; location?: string | null },
): string | undefined {
  if (!isAttemptLaunch(response.url, attempt)) return;
  if (![301, 302, 303, 307, 308].includes(response.status) || !response.location) return;
  const location = response.location.trim();
  if (location.length > 8192)
    throw new AppError('SSO_INVALID', 'Moodle returned an invalid callback.');
  if (location.startsWith('uaamcp://')) return attempt.consume(location);
  // UAA returns its configured mobile protocol even when uaamcp was requested.
  // Accept it only inside this exact launch response; the same passport/site,
  // lifetime, single-use and token validation still apply. No OS scheme handler
  // or existing official-app session is registered, read or intercepted.
  if (location.startsWith('moodlemobile://')) return attempt.consume(location, 'moodlemobile');
  // Normal web redirects (SSO/login/confirmation) must complete in the browser.
  // Moodle may use relative web URLs such as login.php or ?redirect=1. These
  // are ordinary browser navigation, not evidence of a forced custom scheme.
  try {
    const resolved = new URL(location, response.url);
    if (resolved.protocol === 'https:' || resolved.protocol === 'http:') return;
  } catch {
    /* Handled below without retaining the raw Location. */
  }
  throw new CallbackSchemeError(location);
}
