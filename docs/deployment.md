# Deployment

Render is now the selected hosting target. Follow [the Render deployment guide](render.md) and the root render.yaml Blueprint. The Railway instructions below remain an alternative; no Railway resources were created. The OAuth provider requirements apply to either host.

## Local preparation

Requires Node.js 22 or later (22 is the production image), npm, and optionally Docker. No database or university admin account is needed by the implementation; UAA must still permit the custom client.

```sh
npm ci
cp .env.example .env
# Fill the independent encryption key and MCP API key locally.
npm run auth
npm run check
npm test
npm run build
npm start
```

Read [authentication.md](authentication.md) before running the authentication helper. A missing token does not prevent the process from starting, but academic tools will require authentication. Never commit .env, encrypted token files or keys. Both encryption key and encrypted token file together grant access, so exclude both from Git and container build context. Keep encrypted backups and rotate the MCP key independently.

## Railway

The application is prepared for Railway; **no Railway service has been created or deployed by this task**. Complete the following configuration in your own project. A token's IP restrictions may prevent use from Railway even after local authentication succeeds.

1. Push the reviewed code, lockfile and Dockerfile to a private GitHub repository. CI performs strict checking, mocked tests, build and a Docker build on Node 22/24. Connect that repository as a Railway service. Select the Dockerfile builder explicitly for a new service.
2. Configure one replica; no database is needed. Railway supplies PORT. Set NODE_ENV=production, PUBLIC_URL to the final HTTPS origin, MOODLE_URL to the fixed UAA origin, and TOKEN_ENCRYPTION_KEY through Railway's private variables.
3. For the simplest deployment, encode the locally generated **encrypted** file with `node -e "console.log(require('node:fs').readFileSync('.secrets/moodle.enc').toString('base64'))"` and paste that value into the private Railway variable TOKEN_ENCRYPTED_B64. This base64 is still a secret; do not paste it into chat or commit it. The matching TOKEN_ENCRYPTION_KEY is set separately. The process decrypts in memory and needs no volume. A redeploy loads a replaced blob. Alternatively attach a persistent volume at `/data`, set TOKEN_FILE=/data/moodle.enc, leave TOKEN_ENCRYPTED_B64 unset and install the encrypted file there. The runtime uses UID 1000; that UID must own the directory and mode-0600 file. Do not run the application as root to solve volume permissions. Never transfer a plaintext Moodle token.
4. For local/header clients, set AUTH_MODE=bearer and an independently generated 32-byte-or-longer MCP_API_KEY. For ChatGPT use AUTH_MODE=oauth and the provider variables below. The process refuses to start without the selected mode's credentials.
5. Set the healthcheck path to `/health`, timeout to 120 seconds, and restart policy to on failure with three retries. Enable Railway's public HTTPS domain and set PUBLIC_URL accordingly. `/mcp` is the protected endpoint. Keep one replica so rate limits and cache are predictable.
6. Deploy and inspect lifecycle logs. Verify `/health` returns only `{ "status": "ok" }`, unauthenticated requests to `/mcp` return 401, and a local authenticated MCP client can call get_auth_status. Verify Moodle live access again from Railway. An HTTP 200 healthcheck alone does not establish Moodle authentication.
7. Configure and validate ChatGPT OAuth before relying on it. Keep the service bearer-protected during preparation; never temporarily expose an unauthenticated MCP route.

Railway's [current configuration reference](https://docs.railway.com/config-as-code/reference) marks legacy config-as-code deprecated, with existing files supported for legacy services through 2027-01-01. The requested railway.toml is included as a legacy compatibility example. For a new deployment use the dashboard settings above or migrate to Railway's current Infrastructure as Code workflow; do not assume railway.toml will configure a new service indefinitely.

### OAuth provider configuration

This server is an OAuth protected resource, not an authorization server. Use an independently operated OAuth provider supporting:

- Authorization-code flow with PKCE S256, HTTPS endpoints, registered exact redirect URLs, and OIDC or OAuth authorization-server discovery.
- A registered ChatGPT client; configure credentials in ChatGPT if the provider lacks supported dynamic registration or client metadata documents. Restrict sign-in to your own provider account.
- Signed RS256 or ES256 JWT access tokens containing exp, iat, sub, iss, aud and space-separated `moodle:read` in scope.
- Resource/audience binding to `https://YOUR-SERVICE/mcp`, short access-token lifetimes, and provider-managed consent, refresh rotation and revocation.

Set AUTH_MODE=oauth, OAUTH_ISSUER (exact trailing slash matters), OAUTH_JWKS_URL (trusted HTTPS JWKS endpoint), OAUTH_AUDIENCE and OAUTH_SUBJECT. Do not guess the subject from your email; use the provider's actual stable subject. The server checks the signature, issuer, audience, expiry, scope and exact subject. It accepts no other users even if they can authenticate with the issuer. It does not perform token introspection; revoked JWTs can remain usable until they expire, so use short lifetimes and rotate provider credentials when needed.

Protected resource discovery is at `/.well-known/oauth-protected-resource/mcp` and the root well-known route. A 401 includes the metadata URL in WWW-Authenticate. The authorization provider must accept the client's resource request and issue the matching audience. **An external provider has not been provisioned or tested with your ChatGPT account.** Provider-specific setup may be required; if your provider cannot satisfy these contracts, change providers or add a reviewed adapter rather than weakening token validation.

## Docker

```sh
docker build -t uaa-moodle-mcp .
docker run --rm --env-file .env -p 3000:3000 \
  --mount type=bind,source="$(pwd)/.secrets",target=/data,readonly \
  -e TOKEN_FILE=/data/moodle.enc uaa-moodle-mcp
```

For the production image .env must contain NODE_ENV=production and an HTTPS PUBLIC_URL. A local TLS proxy or Railway provides HTTPS; the container listens on HTTP internally. No secret is copied into the image. The helper runs on your local machine, not inside the production image. The final image includes only runtime dependencies and compiled server source.

## Operations

- Authentication invalid or expired: rerun `npm run auth` locally, confirm live validation, replace TOKEN_ENCRYPTED_B64 (or the volume file) with the encrypted result and redeploy. If updating the encryption key too, install the key and encrypted blob/file as a coordinated change. No remote tool updates credentials.
- Missing functions: call get_auth_status to inspect the advertised function names. Tools report UNSUPPORTED_FUNCTION; ask UAA for permitted access if required. Do not invent responses, widen services, or scrape around restrictions.
- Access denied: inspect account/service/IP policy in Moodle and consult UAA. It is not automatically a token expiry.
- Transient failures: at most three attempts; client backoff and bounded concurrency reduce load. Avoid external aggressive polling. Cached sources show original timestamps; fresh=true bypasses caches.
- Logging: JSON lifecycle events only, with Pino redaction. Do not enable request body logging, proxy URL query logging of Moodle downloads, HAR capture uploads, or raw upstream debug logging. Logs contain no student data by design.
- Revocation: revoke in Moodle separately from MCP/provider credentials. Deleting the local file or logging out of Microsoft does not revoke the Moodle token. Remove access at the OAuth provider and let short-lived JWTs expire.
- Shutdown: SIGTERM drains for 15 seconds; long scans may be interrupted safely and retried. Health is liveness, not upstream readiness.
- Updates: run npm ci, tests, strict type checking, build, dependency audit and Docker build before each release. Review package updates; do not auto-apply major SDK changes.

See [chatgpt.md](chatgpt.md) for account restrictions and registration steps.
