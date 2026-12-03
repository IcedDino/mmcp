# Authentication research and validation

Research date: 2026-12-03. **UAA account authentication has NOT been validated.** No student credentials, existing app token, or institutional browser session was accessed during development. A functional proof of concept and mocked tests are separate from university authorization and live compatibility.

## Public observations

The public [UAA login page](https://aulavirtual.uaa.mx/login/index.php) offers CUENTA EDU and an external-user form. A single unauthenticated POST to `/lib/ajax/service.php?info=tool_mobile_get_public_config` with body `[{"index":0,"methodname":"tool_mobile_get_public_config","args":{}}]` returned:

- `wwwroot`: `https://aulavirtual.uaa.mx`; site name AULA VIRTUAL EDUCACION SUPERIOR.
- `enablewebservices=1`, `enablemobilewebservice=1`, `maintenanceenabled=0`.
- `typeoflogin=1`; launch URL `/admin/tool/mobile/launch.php`.
- CUENTA EDU identity provider uses `/auth/oauth2/login.php?id=1`.

The configuration's transient session key was deliberately not saved. These observations establish availability of the mobile browser flow, not permission for this third-party client. The deployed Moodle version, allowed function list, token expiry, IP restrictions, and any forced callback scheme remain unknown. We did not probe credentials against `/login/token.php`, issue tokens, or attempt to change Moodle configuration.

## Supported Moodle flow

Reviewed official sources:

1. [Moodle server launch.php, MOODLE_405_STABLE](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/admin/tool/mobile/launch.php).
2. [Official Moodle app login helper](https://github.com/moodlehq/moodleapp/blob/main/src/core/features/login/services/login-helper.ts), especially `validateBrowserSSOLogin`.
3. [Moodle app deep links](https://moodledev.io/general/app/development/link-handling/deep-linking) and [official network debugging guide](https://moodledev.io/general/app/development/network-debug).
4. [Token lifetime administration](https://docs.moodle.org/500/en/Moodle_app_guide_for_admins).

This is a source-level reference flow, not a claim that UAA runs that exact server version. The launch endpoint receives a service name, client-generated passport, optional scheme and OAuth provider ID. Moodle handles browser login, invokes its token generation and service permission checks for the current user, and returns a callback containing a base64 payload. Its fields are the MD5 of canonical site URL plus passport, the web-service token, and sometimes a private token. MD5 here is Moodle's correlation mechanism, not encryption or a modern cryptographic signature. HTTPS, a random passport, one-use validation, and keeping the callback private are essential.

The default scheme is `moodlemobile`; Moodle can accept another scheme but an administrator can force a scheme. Our proof of concept requests **uaamcp** and never registers or intercepts the official app's scheme. A forced scheme, service rejection, account restriction, or denied university policy is a stop condition. Do not work around it. A successful official app login proves only that the official app works for the account. Open-source client support and technical token issuance do not establish UAA's permission to reuse the mobile service in a personal hosted client; ask UAA support if policy is unclear.

Microsoft SSO and mandatory 2FA occur in the user's normal browser on the university/Microsoft pages. The server and local helper never receive Microsoft passwords or MFA codes. The server does not automate browser login, replay Microsoft cookies, or call the password-based token endpoint.

## Minimal proof of concept: your participation

1. Confirm UAA permits a personal read-only client and hosting of your academic data. If uncertain, ask whether your student account may use `moodle_mobile_app` with a custom client.
2. Run `npm ci`, copy `.env.example` to `.env`, and set a 32-byte base64 `TOKEN_ENCRYPTION_KEY`. Generate it locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Generate a separate `MCP_API_KEY` the same way for local MCP access. Keep both out of Git and chat.
3. Run `npm run auth`. Open the printed **127.0.0.1** URL in your own browser. The helper binds a random loopback port and uses an unguessable path and strict Origin/Host validation.
4. Click the official SSO link. Finish CUENTA EDU authentication and Microsoft 2FA normally. Provider ID 1 is the publicly observed UAA provider. The app requests `service=moodle_mobile_app`, a random passport, and `urlscheme=uaamcp`.
5. This minimal helper does not install an OS protocol handler. If the browser cannot open `uaamcp://`, copy the **new flow's** callback from the launch page link (if shown), or its final redirect Location in your own browser's Network panel with Preserve log enabled before login. Paste only into the local password field. This follows Moodle's documented debugging approach; do not export HAR files, browser session cookies, or official-app tokens. A system URL scheme cannot be replaced with an arbitrary HTTP callback. If UAA forces `moodlemobile`, stop and consult UAA.
6. The helper checks the scheme, site/passport correlation, 15-minute lifetime and single use, discards the private token, and calls `core_webservice_get_site_info` live. It writes `.secrets/moodle.enc` only after a valid response and shows the advertised function names. A rejected or malformed callback requires a fresh attempt. Do not paste the callback or token into this conversation.
7. Start `npm run dev`; connect a local MCP client with the separate bearer key and call `get_auth_status`. Verify courses, an assignment, a known submission, grades, a calendar range and resource metadata against your Moodle UI. Record only non-sensitive results in the checklist below.

A browser is required for initial authentication and reauthentication. A native local client with a registered `uaamcp` handler would improve UX but is not required for this manual proof of concept. Railway does not log into Microsoft and exposes no remote Moodle-token upload route.

## Lifetime, renewal and revocation

Moodle mobile tokens are separate from Microsoft's approximately 24-hour browser session. The launch callback does not convey a reliable expiry. Moodle administrators can configure token lifetime and service/IP restrictions. Do not infer a lifetime from SSO or promise indefinite access. `get_auth_status` returns expiration as unknown until independently established. The encrypted store can enforce a known `expiresAt`, but the helper does not invent one.

There is no implemented refresh-token grant for Moodle web-service tokens. Reauthentication reruns the supported browser launch; Moodle may reuse an existing valid token or issue a new one. Invalid-token responses clear the response cache and return `AUTH_REQUIRED`. Access exceptions are distinguished as `ACCESS_DENIED`, since service permission/IP restrictions can cause them. Transport failures are not described as successful authentication.

Revoke in Moodle's user Security keys / token management screen if your site's version exposes it, otherwise ask UAA to revoke the service token. Logging out of Microsoft or deleting the encrypted file is not proof of Moodle token revocation. Reauth may reuse the same mobile token, so revoking it can affect the official app. Rotate the separate MCP access credentials and revoke OAuth sessions independently.

## Validation checklist (pending user login)

- [ ] UAA policy permits this custom client and hosting arrangement.
- [ ] Custom `uaamcp` browser flow accepted; no forced official-app scheme.
- [ ] Live site-info token validation succeeded.
- [ ] Actual function list recorded privately; missing functions identified.
- [ ] Courses, due dates, extensions, submission state and grades match the UI.
- [ ] Token works from the intended Railway egress IP.
- [ ] Expiry/revocation and reauthentication behavior observed.
- [ ] ChatGPT account exposes an eligible custom MCP connection and OAuth connection succeeds.

Until completed, the release is implementation-ready for evaluation, not a validated production UAA integration.
