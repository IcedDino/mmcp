# Managed OAuth setup

The server verifies signed JWT access tokens from an external provider. No custom authorization server, password database or token-refresh service is implemented. The provider handles authorization-code + PKCE, consent, refresh and revocation. Auth0 is the prepared option; another provider must expose equivalent HTTPS discovery and JWKS endpoints.

## Auth0 preparation

1. Create a tenant and an API with identifier `https://uaa-moodle-mcp.onrender.com/mcp`, RS256 access tokens and permissions `moodle:read`, `moodle:write` and `moodle:link`. Grant read for academic retrieval, write for assignment attachments and link only to the local account-linker client.
2. Enable the tenant's **Resource Parameter Compatibility Profile**, so MCP's resource parameter selects the API audience. Auth0 describes this in its [MCP integration guidance](https://auth0.com/blog/registering-mcp-clients-with-cimd-in-auth0/). Confirm tokens have the expected aud and space-delimited scope; opaque tokens and ID tokens are rejected.
3. Create a public **Native** application for the account-linking helper: Authorization Code grant with PKCE, token endpoint authentication `none`, and exact allowed callback `http://127.0.0.1:8766/oauth/callback`. Keep its client ID public. Enable the login connection and read/link permissions for this client.
4. For ChatGPT, use a separate application and the exact callback displayed in its custom-MCP setup. Enable authorization-code/PKCE and refresh support. Configure read and optional write access; it does not need link permission. Enter any confidential-client secret only in ChatGPT's supported OAuth setup, never in chat. Alternatively use provider-supported CIMD registration if available; Auth0 currently labels dynamic CIMD support Early Access. Pre-registration avoids depending on that rollout.

The exact issuer, JWKS URL, audience, callback and token endpoint methods must match live provider metadata. See [OpenAI's authentication requirements](https://developers.openai.com/plugins/build/auth). Do not guess a callback from an older guide or change Moodle/Microsoft SSO settings for this independent login.

## Verify the owner before changing authentication

Set the local `.env` values `MCP_OAUTH_ISSUER` to the provider's exact issuer, `MCP_OAUTH_CLIENT_ID` to the public Native application's client ID, and `MCP_OAUTH_SERVER` to the deployed server's bare HTTPS origin. These are public identifiers. Keep any confidential ChatGPT application secret out of the local helper.

Run `npm run auth:owner` from a local terminal. On macOS it opens Safari using your existing browser session; other platforms open a separate Google Chrome window. It requests only `moodle:read` and receives the authorization code at the registered loopback callback using PKCE. This is an Auth0 application-user login, separate from signing into the Auth0 management dashboard or Microsoft/Moodle. The helper can run while the deployed server still uses bearer authentication: it pins the configured provider's public discovery and expected resource locally.

The helper verifies the access token signature, issuer, audience, expiry, subject and read scope. It then saves only the issuer, audience, verified subject and verification time in ignored `.secrets/oauth-owner.json` with owner-only permissions. It does not save access or refresh tokens. Use that verified subject as `OAUTH_SUBJECT` before switching Render to OAuth. A failed check creates no new identity record; an existing record is not proof that the latest attempt succeeded. Require the success message and matching verification time.

After the OAuth deployment is live, run `npm run auth:owner -- --verify-server`. The helper uses its in-memory access token to initialize the remote MCP transport, list tools, validate Moodle authentication and retrieve a fresh page of courses. It prints only tool/course counts and validation status, then discards the token. This check performs no assignment writes. An owner identity record alone does not establish that the deployed server accepts OAuth.

## Configure the existing Render service

Use the directly managed service's Environment page or a merging environment update. Do not apply a new Blueprint over the existing service accidentally. Preserve the encryption key and encrypted Moodle token.

```dotenv
AUTH_MODE=oauth
OAUTH_ISSUER=https://YOUR-TENANT.auth0.com/
OAUTH_JWKS_URL=https://YOUR-TENANT.auth0.com/.well-known/jwks.json
OAUTH_AUDIENCE=https://uaa-moodle-mcp.onrender.com/mcp
OAUTH_SUBJECT=YOUR-OWNER-USER-ID
ENABLE_ASSIGNMENT_UPLOADS=true
```

Start in owner-only mode (`MULTI_USER=false`) and confirm that account's JWT read and write behavior. Wrong signatures, issuer, audience, expiry, subject or scopes must fail. The old bearer key is not accepted after switching AUTH_MODE. Provider configuration alone does not validate a user's login; verify the owner before switching the deployment.

For other users, follow [multi-user.md](multi-user.md), provision durable encrypted credential storage, and enable MULTI_USER with TOKEN_DIRECTORY. Relink the owner's Moodle account through the new per-user route before relying on it: the owner's environment blob is intentionally not a fallback in that mode. Add an additional test account and verify it cannot retrieve the owner's courses or use write tools without permission.

### Deployment verification, 2026-12-03

The existing Render service was switched to owner-only OAuth after a GitHub login produced a locally verified owner identity. Deploy `dep-dc8uhlei0phs73a2f97g` became live using commit `52498603b2c89a8c19107b2caf9523c5eab87574`. Upload tools are enabled, and protected-resource metadata advertises read/write scopes. The health endpoint returned 200; unauthenticated requests, a malformed bearer token and the previous MCP API key returned 401. The existing encrypted Moodle credentials were preserved. Successful authenticated remote MCP reads after this switch still require the local `--verify-server` check or a connected client's end-to-end test. No assignment upload has been performed as part of deployment verification.

## Connect ChatGPT

On an eligible account/workspace, open Plugins → plus → Add custom MCP server. Use `https://uaa-moodle-mcp.onrender.com/mcp`, choose OAuth, and complete the configured provider flow. Refresh the scan after enabling the new upload tools. Validate get_auth_status and get_courses before trying assignment writes. File selection is passed through the host's file-parameter contract; never paste credentials or signed download URLs into chat.

The [current Help Center](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) documents custom MCP connections for Business and Enterprise/Edu on web; it does not establish availability for this user's Plus account. Use the controls actually offered to the account and its workspace. Local MCP clients remain a supported option. Work and Dots need their own permitted plugin installation and end-to-end checks; neither is automatically enabled by this deployment.

Provider client secrets belong in the provider/ChatGPT setup, not this conversation. Live OAuth validation remains outstanding until the owner signs in and the remote server accepts the resulting identity.
