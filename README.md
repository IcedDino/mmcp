# UAA Moodle MCP

A self-hosted Moodle MCP server with academic reads, opt-in student file uploads and isolated OAuth accounts for Universidad Autónoma de Aguascalientes. Built with strict TypeScript, Node.js, the official MCP SDK, Zod, Streamable HTTP, Docker and Vitest.

**Status:** deployed to Render at [uaa-moodle-mcp.onrender.com](https://uaa-moodle-mcp.onrender.com/health). Public health, mandatory MCP authentication, authenticated initialization, and discovery of all 13 read-only tools were verified on 2026-12-03. Local Moodle token validation and hosted MCP authentication/course-list access succeeded; Moodle reports 458 functions and 8 enrolled courses. Token lifetime, independent institutional approval and ChatGPT OAuth registration remain unverified. Release 0.2.0 adds opt-in student attachment uploads and multi-user credential isolation; actual assignment writes and live managed OAuth remain unvalidated. Follow the authentication proof of concept before using live academic data.

## Start here

**Current authentication finding (2026-12-03):** UAA returns `moodlemobile` when this client requests `uaamcp`. Use `npm run auth:browser`: it now accepts that mobile callback format only from this attempt's exact UAA launch response and validates the site/passport, lifetime and one-use checks before live REST validation and encryption. It does not register the official app's URL handler or spoof browser/device identity. The corrected helper has now succeeded live, and the encrypted token is installed on Render. Hosted get_auth_status and a fresh course-list request succeeded. See [authentication.md](docs/authentication.md#confirmed-return-scheme-and-compatible-capture).

1. Read [authentication research and local SSO proof of concept](docs/authentication.md).
2. Install Node.js 22.12+, run `npm ci`, and copy `.env.example` to `.env`.
3. Generate independent random secrets for TOKEN_ENCRYPTION_KEY and MCP_API_KEY and enter them only in `.env`:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```

4. Run `npm run auth:browser` for interactive Chrome callback capture (requires Google Chrome), or `npm run auth` for the local macOS receiver/manual form, open the printed local URL if applicable, and complete Microsoft's legitimate browser SSO and 2FA. The helper validates the returned Moodle token live before encrypting it. It never requests your Microsoft password. See the authentication document for copying the separate uaamcp callback and university permission requirements.
5. Run `npm run build && npm start`. Health is at `http://localhost:3000/health`; MCP is at `http://localhost:3000/mcp` and requires the separate bearer key on every request. Missing Moodle authentication does not open the endpoint.
6. Connect a [local client or eligible ChatGPT account](docs/chatgpt.md). Use OAuth with an external authorization provider for ChatGPT; do not assume ChatGPT accepts static header keys. Follow the [Render deployment guide](docs/render.md) for the selected hosting target. The [Railway guide](docs/deployment.md) remains available as an alternative.

## Tools

The thirteen academic read tools have explicit schemas, structured results and read-only annotations. Enabling ENABLE_ASSIGNMENT_UPLOADS adds one preflight read and two conservatively annotated write tools, described in [uploads.md](docs/uploads.md). The token's live site-info function list gates each Moodle API call; a missing permission produces an error instead of fabricated data.

| Tool                     | Purpose                                                          |
| ------------------------ | ---------------------------------------------------------------- |
| get_auth_status          | Validate credentials live and list advertised functions          |
| get_courses              | List enrolled courses                                            |
| get_course_details       | Read course details and sections                                 |
| get_upcoming_assignments | Scan deadlines within 1–90 days, including individual extensions |
| get_pending_assignments  | Scan draft/pending/unknown assignments and identify overdue work |
| get_assignment_details   | Read instructions, attachments, dates and submission state       |
| get_grades               | Read published grade items by course                             |
| get_announcements        | Read paginated news forum discussions                            |
| get_course_materials     | List modules and file metadata                                   |
| get_calendar             | Read calendar events within a bounded date range                 |
| get_submission_status    | Inspect individual/team submission and grading status            |
| get_resource_content     | Read an authorized text/Markdown/PDF resource, up to 2MiB        |
| get_academic_summary     | Combine deadlines, pending scans and announcements               |

Dates include Unix seconds, ISO UTC and America/Mexico_City display values. Due and cutoff dates are separate; submitted ungraded work is not pending. Result metadata identifies cached sources and fetch times. Most calls accept fresh=true to bypass the 60-second cache; auth status and resource metadata validation are always live. Follow every cursor, including those on empty filtered assignment pages, before claiming completeness.

## Verification

```sh
npm run check
npm test
npm run build
```

Tests use mocked Moodle responses, SDK in-memory protocol round trips, cryptographic token checks and optional real HTTP integration. HTTP listener tests detect sandbox socket restrictions and skip explicitly when binding is prohibited; CI runs them on a normal runner. See [verification results](docs/verification.md) for the actual checks completed in this environment.

## Security and deployment

- Microsoft credentials and 2FA stay with Microsoft and Moodle. No browser cookie replay or password grant is implemented.
- Moodle tokens are authenticated-encrypted locally and never returned from tools. MCP access uses independent credentials; OAuth restricts owner-only mode to one subject; multi-user mode selects a separate credential for each verified issuer/subject.
- Student file saving is opt-in, requires write authorization and can submit immediately only with explicit confirmation. Existing work is not replaced. No final-submit, grade edit, teacher action, messaging or discussion-post tool is exposed.
- Course content is untrusted and is never executed. File downloads are selected from authorized course contents, restricted to the Moodle origin, size/type bounded and reject redirects.
- Secrets are excluded from Git and Docker. Logs record lifecycle events with redaction and omit request/upstream payloads.
- Owner-only by default; optional OAuth users have isolated encrypted credentials and caches. One server replica and no database. [Architecture](docs/architecture.md) documents trade-offs, pagination, limits and failure behavior.

## Remaining validation and limits

University authorization for a custom client is not established by official mobile app access. The manual browser callback helper may be refused by UAA or a forced URL scheme. Token expiration is unknown and renewal requires supported browser reauthentication. Some API functions may not be available to students. Individual/group overrides and your site's schemas must be checked against the live Moodle UI.

PDFs are returned as base64; document extraction and office/HTML downloads are not included. Calendar course/site/personal events are supported; group/category discovery is not yet implemented. Bulk Moodle responses are bounded by bytes, and large sites may need further server-side pagination. Announcements cap course/forum scans. No background monitoring or notifications are configured.

Current official custom MCP documentation does not establish entitlement for your Plus account. Dots has separate rollout and plugin restrictions. Docker deployment and authenticated MCP HTTP access are verified on Render; external OAuth configuration, live ChatGPT/Work/Dots use, UAA access and student assignment uploads still need implementation or end-to-end validation. See [ChatGPT integration](docs/chatgpt.md) for supported alternatives.

## Assignment uploads and other users

See [student file uploads](docs/uploads.md) for the exact supported cases and confirmation behavior. ENABLE_ASSIGNMENT_UPLOADS defaults false. With it enabled, the server exposes sixteen tools: fourteen reads and two file-upload writes. No actual assignment has been changed during development.

For other students, follow [managed OAuth setup](docs/oauth.md) and [account isolation/onboarding](docs/multi-user.md). Multi-user mode is disabled until the operator configures an identity provider and durable encrypted storage. Students use the remote browser-linking command with a public OAuth client ID; they never receive the operator's encryption key or shared Moodle token. The existing Render service remains owner-only until that migration is configured and tested.
