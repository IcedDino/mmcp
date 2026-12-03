# UAA Moodle MCP

A personal, self-hosted, read-only Moodle MCP server for Universidad Autónoma de Aguascalientes. Built with strict TypeScript, Node.js, the official MCP SDK, Zod, Streamable HTTP, Docker and Vitest.

**Status:** implemented with mocked/protocol tests and prepared for Render deployment. Your UAA login, permitted third-party access, token lifetime, hosting connectivity and ChatGPT registration remain unvalidated. No university account was accessed and no hosting resources were created. Follow the authentication proof of concept before using live academic data.

## Start here

1. Read [authentication research and local SSO proof of concept](docs/authentication.md).
2. Install Node.js 22.12+, run `npm ci`, and copy `.env.example` to `.env`.
3. Generate independent random secrets for TOKEN_ENCRYPTION_KEY and MCP_API_KEY and enter them only in `.env`:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```

4. Run `npm run auth`, open the printed local URL, and complete Microsoft's legitimate browser SSO and 2FA. The helper validates the returned Moodle token live before encrypting it. It never requests your Microsoft password. See the authentication document for copying the separate uaamcp callback and university permission requirements.
5. Run `npm run build && npm start`. Health is at `http://localhost:3000/health`; MCP is at `http://localhost:3000/mcp` and requires the separate bearer key on every request. Missing Moodle authentication does not open the endpoint.
6. Connect a [local client or eligible ChatGPT account](docs/chatgpt.md). Use OAuth with an external authorization provider for ChatGPT; do not assume ChatGPT accepts static header keys. Follow the [Render deployment guide](docs/render.md) for the selected hosting target. The [Railway guide](docs/deployment.md) remains available as an alternative.

## Tools

All tools have explicit schemas, structured results, and read-only annotations. The token's live site-info function list gates each Moodle API call; a missing permission produces an error instead of fabricated data.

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
- Moodle tokens are authenticated-encrypted locally and never returned from tools. MCP access uses independent credentials; OAuth restricts access to one configured subject.
- No submission, grade edit, messaging, discussion post, view-tracking API or Moodle mutation tool is exposed.
- Course content is untrusted and is never executed. File downloads are selected from authorized course contents, restricted to the Moodle origin, size/type bounded and reject redirects.
- Secrets are excluded from Git and Docker. Logs record lifecycle events with redaction and omit request/upstream payloads.
- Single user and one server replica; no database. [Architecture](docs/architecture.md) documents trade-offs, pagination, limits and failure behavior.

## Remaining validation and limits

University authorization for a custom client is not established by official mobile app access. The manual browser callback helper may be refused by UAA or a forced URL scheme. Token expiration is unknown and renewal requires supported browser reauthentication. Some API functions may not be available to students. Individual/group overrides and your site's schemas must be checked against the live Moodle UI.

PDFs are returned as base64; document extraction and office/HTML downloads are not included. Calendar course/site/personal events are supported; group/category discovery is not yet implemented. Bulk Moodle responses are bounded by bytes, and large sites may need further server-side pagination. Announcements cap course/forum scans. No background monitoring or notifications are configured.

Current official custom MCP documentation does not establish entitlement for your Plus account. Dots has separate rollout and plugin restrictions. External OAuth configuration, live ChatGPT/Work/Dots use, Docker runtime and Render deployment need their own end-to-end validation. See [ChatGPT integration](docs/chatgpt.md) for supported alternatives.
