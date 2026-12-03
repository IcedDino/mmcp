import { createHash, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, customFetch } from 'jose';
import type { Config } from '../config/index.js';
export type AccessIdentity = { issuer: string; subject: string; scopes: string[] };
export function createIdentityVerifier(config: Config, fetcher?: typeof fetch) {
  const jwks =
    config.AUTH_MODE === 'oauth'
      ? createRemoteJWKSet(
          new URL(config.OAUTH_JWKS_URL!),
          fetcher ? { [customFetch]: fetcher } : undefined,
        )
      : undefined;
  return async (header: string | undefined) => {
    if (!header?.startsWith('Bearer ') || header.length > 16384) return undefined;
    const token = header.slice(7);
    if (config.AUTH_MODE === 'bearer')
      return timingSafeEqual(
        createHash('sha256').update(token).digest(),
        createHash('sha256').update(config.MCP_API_KEY!).digest(),
      )
        ? { issuer: config.PUBLIC_URL, subject: 'owner', scopes: ['moodle:read', 'moodle:write'] }
        : undefined;
    try {
      const { payload } = await jwtVerify(token, jwks!, {
        issuer: config.OAUTH_ISSUER,
        audience: config.OAUTH_AUDIENCE,
        algorithms: ['RS256', 'ES256'],
        requiredClaims: ['exp', 'sub', 'iat'],
      });
      if (
        (config.OAUTH_SUBJECT && payload.sub !== config.OAUTH_SUBJECT) ||
        !payload.sub ||
        typeof payload.scope !== 'string'
      )
        return undefined;
      return {
        issuer: config.OAUTH_ISSUER!,
        subject: payload.sub,
        scopes: payload.scope.split(' ').filter(Boolean),
      };
    } catch {
      return undefined;
    }
  };
}
export function createAccessVerifier(
  config: Config,
  fetcher?: typeof fetch,
  requiredScope = 'moodle:read',
) {
  const verify = createIdentityVerifier(config, fetcher);
  return async (header: string | undefined) =>
    !!(await verify(header))?.scopes.includes(requiredScope);
}
