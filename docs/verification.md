# Verification

Verification date: 2026-12-03. No Moodle student credentials or live academic data were used. Mock fixtures are test-only; there is no production fake-data fallback.

| Check                                                                                 | Result                                                                                              |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Strict TypeScript, `npm run check`                                                    | Passed                                                                                              |
| Vitest, `npm test`                                                                    | 76 passed, 2 skipped, 78 total across 6 files                                                       |
| Production compilation, `npm run build`                                               | Passed                                                                                              |
| Formatting, `npm run format:check`                                                    | Passed                                                                                              |
| Registry bulk advisory check of resolved lockfile package versions                    | No affected packages returned after dependency updates                                              |
| SDK in-memory tool contract round trips                                               | All 13 tools tested, with unavailable-auth failure paths                                            |
| SDK Streamable HTTP core using Web Request/Response                                   | Initialization, tools/list and tools/call passed without sockets                                    |
| OAuth access-token verification with generated RSA keys and mocked trusted JWKS fetch | Signature/claims path, owner, audience, issuer, expiration, scope and malformed-token checks passed |
| Real HTTP listener integration                                                        | 2 tests skipped: environment rejects binding 127.0.0.1 with EPERM                                   |
| Docker build/runtime                                                                  | Not verified: Docker daemon access denied by this environment                                       |
| GitHub Actions                                                                        | Workflow prepared for Node 22/24 and Docker build; not run on GitHub                                |
| UAA public configuration                                                              | Successful unauthenticated public-config request; mobile and web services enabled                   |
| UAA SSO/token/account data                                                            | Not validated; requires your browser login and university permission                                |
| Render Blueprint schema                                                               | Passed offline validation against Render's published JSON Schema; remote validation not performed   |
| Render deployment and egress compatibility                                            | Not deployed; connection and source repository pending                                              |
| Railway deployment and egress compatibility                                           | Not deployed or validated                                                                           |
| ChatGPT/Work/Dots OAuth connection                                                    | Not validated; account entitlement and external OAuth setup required                                |

Local checks ran on macOS with Node v26.8.1, npm 11.19.0 and Vitest 4.1.12. The intended production runtime is Node 22.12+ (Docker uses the Node 22 image). The CI matrix will exercise Node 22 and 24 on a normal Linux runner.

Tests cover request encoding and runtime validation, function discovery, explicit read-function enforcement, invalid-token detection, cache credential invalidation and expiry, cache byte/entry bounds, transient retry limits, malformed/invalid JSON responses, nested outgoing Moodle schemas, encrypted token storage/tampering/expiry and environment-blob storage, one-use SSO callbacks and site correlation, all tool annotations and structured output, invalid filters, ungraded submitted work, drafts, overdue and offline work, team submissions, individual extensions, empty-page cursors, untrusted inline content without file URLs, token URL redaction, and resource origin/type/stream-size restrictions.

The two socket tests automatically run when listening is permitted; they check the actual Express endpoint's authentication and Origin boundaries, invalid JSON, authenticated SDK handshake, protected-resource discovery and OAuth challenges. Their absence locally is not counted as a successful endpoint runtime test. The SDK HTTP core is independently exercised without sockets.

The advisory check used the npm registry's `/-/npm/v1/security/advisories/bulk` endpoint with package names and versions from package-lock.json. The initial dependency set had advisories in Zod and test dependencies; the final set uses patched versions. An empty advisory response is a point-in-time dependency check, not an application security certification.

Before production, complete the live checklist in [authentication.md](authentication.md), run CI and Docker on a host that permits those operations, and verify your chosen OAuth provider and ChatGPT surface end to end.

Render preparation added four configuration tests covering the automatic platform HTTPS URL, explicit custom-domain precedence, rejection of insecure production URLs, and unchanged local defaults. The official Render CLI v2.40.0 was downloaded to a temporary directory; login could not reach api.render.com because terminal DNS access is restricted. Render connection and a source repository are still needed. A local .env was generated with independent secrets, excluded from Git and Docker; no Moodle token was obtained.
