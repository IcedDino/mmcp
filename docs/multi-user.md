# Separate Moodle accounts with OAuth

The default deployment is owner-only. Multi-user support is explicit and must never fall back to the owner's environment token. All students currently use the configured UAA origin; accepting arbitrary universities is outside this release.

In multi-user mode, a verified OAuth issuer + subject selects one encrypted credential file and its own Moodle client/cache. Filenames are SHA-256 identifiers, not user-provided paths. Each identity gets an HKDF-derived AES-GCM key, so moving one user's encrypted file to another user's path fails authentication. Removing a user's link affects that record only. The global TOKEN_ENCRYPTED_B64 is not used by the multi-user client factory.

The account routes are separate from MCP and require a valid access token with `moodle:link`:

| Route                        | Behavior                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| GET /account/moodle-token    | Reports whether account linking is enabled and a credential record is available; never returns credentials. |
| POST /account/moodle-token   | Validates this user's Moodle token live, then stores it encrypted for that OAuth identity.                  |
| DELETE /account/moodle-token | Removes this user's stored credential. It does not revoke the original token on Moodle.                     |

POST linking is rate limited per identity and globally bounded. Origin checks and JWT verification remain enforced. All MCP methods require moodle:read; student writes also require moodle:write. A new OAuth user with no linked token sees authentication required, never the owner's data.

## Storage before enabling other users

Configure `MULTI_USER=true`, `AUTH_MODE=oauth` and an explicit `TOKEN_DIRECTORY` on durable storage. For local development use `.secrets/accounts`. For Render, use a persistent mount such as `/var/data` with `TOKEN_DIRECTORY=/var/data/moodle-accounts`. Verify the container's node user can write the mounted directory before enabling account linking. Keep one service instance and back up the encrypted records and encryption key separately. Losing/rotating the master key requires relinking accounts unless you implement a controlled re-encryption migration.

[Render disks](https://render.com/docs/disks) require paid compute, persist only files under the mount and prevent horizontal scaling and zero-downtime deploys. No paid plan or disk has been provisioned here. The current free service remains owner-only. An external encrypted credential repository is an alternative if future scale needs multiple instances; PostgreSQL is not necessary for this small single-instance design.

OAuth subject restriction is optional only in multi-user mode: leave OAUTH_SUBJECT set for a private pilot, or unset it when intentionally accepting other independently linked users. For owner-only OAuth, it is required. Never enable multiple OAuth subjects while using a fixed shared Moodle client; startup rejects that combination.

## Student onboarding

After the operator configures the provider and persistent storage as described in [oauth.md](oauth.md), distribute the repository and the **public** native-client ID and issuer. Do not distribute the operator's .env, MCP access key, encryption key, encrypted token or existing browser profile.

Each student installs Node.js 22.12+ and Google Chrome, clones the repository and runs npm ci. They set these public local values:

```dotenv
MCP_OAUTH_ISSUER=https://YOUR-TENANT.auth0.com/
MCP_OAUTH_CLIENT_ID=YOUR-PUBLIC-NATIVE-CLIENT-ID
```

Then:

```sh
npm run auth:browser -- --server https://uaa-moodle-mcp.onrender.com
```

The helper first authenticates to the managed provider through the official MCP SDK authorization-code/PKCE flow and a state-bound loopback callback at `http://127.0.0.1:8766/oauth/callback`. It pins the configured issuer and resource, checks the callback issuer when present, and keeps OAuth credentials in memory. It checks the server's linking endpoint before beginning Moodle sign-in. The student then completes UAA Microsoft sign-in and 2FA in the separate visible Chrome window. Only that attempt's Moodle callback is read. Live validation precedes the authenticated HTTPS link request, and the server validates it again before encryption. No server encryption key is needed on the student's computer.

The student connects ChatGPT using the same OAuth account. Future tool calls select that account's Moodle credential. Repeat the local linking command after Moodle expiry/revocation; provider login/refresh is managed separately. Do not enter Moodle tokens into ChatGPT, the MCP tool arguments, or an OAuth client-secret field.

This path has mock and isolation tests; it still needs a live managed-provider, persistent-storage, two-account and ChatGPT end-to-end check before public launch. The provider's signup policy, rate limits, account recovery, refresh/revocation and institutional terms need operator configuration. This is an initial multi-user foundation, not a claim of a completed public rollout.
