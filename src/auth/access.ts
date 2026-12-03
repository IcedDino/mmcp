import { createHash, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, customFetch } from 'jose';
import type { Config } from '../config/index.js';
export function createAccessVerifier(config: Config, fetcher?: typeof fetch) {
  const jwks =
    config.AUTH_MODE === 'oauth'
      ? createRemoteJWKSet(
          new URL(config.OAUTH_JWKS_URL!),
          fetcher ? { [customFetch]: fetcher } : undefined,
        )
      : undefined;
  return async (header: string | undefined) => {
    if (!header?.startsWith('Bearer ') || header.length > 16384) return false;
    const token = header.slice(7);
    if (config.AUTH_MODE === 'bearer')
      return timingSafeEqual(
        createHash('sha256').update(token).digest(),
        createHash('sha256').update(config.MCP_API_KEY!).digest(),
      );
    try {
      const { payload } = await jwtVerify(token, jwks!, {
        issuer: config.OAUTH_ISSUER,
        audience: config.OAUTH_AUDIENCE,
        algorithms: ['RS256', 'ES256'],
        requiredClaims: ['exp', 'sub', 'iat'],
      });
      return (
        payload.sub === config.OAUTH_SUBJECT &&
        typeof payload.scope === 'string' &&
        payload.scope.split(' ').includes('moodle:read')
      );
    } catch {
      return false;
    }
  };
}
