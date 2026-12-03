# Deploy to Render

Render is the selected hosting target. The existing server was deployed successfully through the connected Render integration on 2026-12-03. The CLI remains unauthenticated in this environment; the deployment used the confirmed My Workspace account and the pushed Git repository.

## Current live service

| Item                      | Value                                                     |
| ------------------------- | --------------------------------------------------------- |
| Service                   | uaa-moodle-mcp                                            |
| Public endpoint           | https://uaa-moodle-mcp.onrender.com/mcp                   |
| Health endpoint           | https://uaa-moodle-mcp.onrender.com/health                |
| Dashboard                 | https://dashboard.render.com/web/srv-dc8prqnf3r2c73c147hg |
| Source                    | https://github.com/IcedDino/mmcp, main                    |
| Deployed commit           | 8a95361ad03041e76db507ea439230b36bb0d623                  |
| Deployment ID             | dep-dc8qsmrrjlhs73fa344g                                  |
| Verified deployment state | live                                                      |
| Compute                   | Free, one Docker web-service instance in Oregon           |
| MCP authentication        | Bearer mode, using the separate local MCP_API_KEY         |

The live service was created directly, not through a Blueprint sync. The root render.yaml remains a deployment template; it is not currently managing this service. Do not apply it as a second Blueprint without reviewing adoption versus duplicate-resource behavior. The live service currently auto-deploys main on commit and uses Render's default TCP readiness check. Its application `/health` endpoint was independently verified to return 200. To make Render use an HTTP readiness check, set `/health` in the service Dashboard's Health Checks settings; the connected create-service tool did not expose that field.

The original deployment verified authenticated initialization and discovery of all 13 read-only tools. After the user completed local Chrome SSO and live token validation, the encrypted token blob and matching encryption key were merged into the existing service configuration through Render on 2026-12-03. Other environment variables, including the MCP access key, were preserved. The update automatically triggered deployment dep-dc8qsmrrjlhs73fa344g, which reached live. Hosted get_auth_status now reports authenticated and 458 advertised functions; a fresh get_courses request returned one course from a total of 8. Health returned 200 and unauthenticated MCP returned 401. The required read functions were all present in discovery. These checks establish working hosted Moodle authentication and course-list retrieval; other tool behaviors, student assignment-file uploads and ChatGPT OAuth still require separate validation or implementation. Temporary local verification files were removed. The deployed source commit remains the original read-only release; the new authentication helpers currently run from the local workspace.

## Deployment configuration

The Blueprint uses the existing Dockerfile, Oregon region, port 10000, and the free compute plan for initial evaluation. Render's [free services](https://render.com/docs/free) sleep after 15 minutes without inbound traffic and can take about a minute to wake. Choose an always-on paid compute plan before relying on prompt deadline checks or background callers. Keep a single instance for this personal service. No database or persistent disk is needed: the encrypted Moodle token can be stored in a private environment variable.

The application uses Render's [RENDER_EXTERNAL_URL](https://render.com/docs/environment-variables) as its public URL automatically when PUBLIC_URL is unset. For a custom domain, explicitly set PUBLIC_URL to that HTTPS origin. Do not import the complete local `.env` into Render: its development PUBLIC_URL would override the platform URL. Add only the named production secrets below.

The template Blueprint configures `autoDeployTrigger: checksPass` so its managed application deploys wait for GitHub checks. That template setting does not configure the directly created live service. Render Blueprint syncs are a separate mechanism; review infrastructure changes before pushing them. Initial deployment and secret changes still require observing Render's successful deploy state.

## Publish the code

Render builds from a Git repository or container registry, rather than directly uploading this local directory. Create or identify a private GitHub repository, authorize Render to read it, and push the reviewed source including render.yaml and package-lock.json. Do not push .env, .secrets, token files, dependencies, build output or local package caches; the repository and Docker ignore files exclude them.

If publishing a fresh repository from your own terminal, install and authenticate GitHub CLI first, then run this only if this directory still has no Git repository and the remote repository does not already exist:

```sh
cd /Users/jovanyflores/Development/moodleMCP
git init -b main
git add .
git diff --cached --stat
# Review the staged file list before committing.
git commit -m "Build read-only UAA Moodle MCP server with Render deployment"
gh repo create uaa-moodle-mcp --private --source=. --remote=origin --push
```

For an existing repository, use its normal checkout/remote workflow instead of creating a duplicate. No GitHub repository or commit has been created by this task.

## Credentials

Use the local `.env` generated for this application, or follow [the README](../README.md) to create it. Two independent secrets are needed for the initial bearer-protected deployment:

| Render environment variable | Value                                                     |
| --------------------------- | --------------------------------------------------------- |
| TOKEN_ENCRYPTION_KEY        | The exact 32-byte base64 key from your local .env         |
| MCP_API_KEY                 | Your separate high-entropy MCP access key from local .env |

The Blueprint prompts for both with `sync: false`; neither value is committed. Supply them only through Render's Environment page or the CLI's local secret input file, never through chat. Preserve TOKEN_ENCRYPTION_KEY when reauthenticating Moodle. Changing it without re-encrypting the Moodle token makes the stored token unreadable.

A fresh deployment can run without a Moodle token; get_auth_status then reports authentication required. Process health does not mean UAA access is validated.

## Create the service

The [Render Dashboard Blueprint flow](https://render.com/docs/infrastructure-as-code) is the simplest path:

1. Open https://dashboard.render.com and choose New > Blueprint.
2. Connect the private repository and select its main branch.
3. Use render.yaml at the repository root. Review the one web service and selected plan.
4. Supply TOKEN_ENCRYPTION_KEY and MCP_API_KEY in the private secret inputs.
5. Deploy the Blueprint. Wait for its Docker build, health check and successful live deployment; capture the actual onrender.com URL. Do not infer the hostname from the service name.

The Render connection in this conversation can also manage deployment after it is connected and a repository is available. Do not assume that suggesting the connection has authenticated it.

### CLI alternative

The current [Render CLI](https://render.com/docs/cli) supports Blueprint creation as an early-access feature. Commands below match v2.40.0. Run in an unrestricted terminal; this coding environment currently cannot resolve api.render.com for CLI login.

```sh
brew install render
render login
render workspace set
render blueprints validate render.yaml
render ea blueprints create --repo https://github.com/YOUR-ACCOUNT/uaa-moodle-mcp --branch main
```

The create command prints a Blueprint ID beginning `exs-` and plans its changes. It reads the pushed repository, so local unpushed changes are not deployed. When the plan requires secrets, the CLI writes an empty manual-input JSON template under `~/.render/state/manual-env-vars/BLUEPRINT_ID.json` (or under RENDER_CLI_CONFIG_DIR if set). Fill in the two secret values in that file locally, then approve:

```sh
render ea blueprints approve BLUEPRINT_ID
```

Alternatively approve and enter secrets in the Render Dashboard. Follow the deployment there until it is live. For later service deploys, using the real service ID returned by Render:

```sh
render deploys create SERVICE_ID --wait --output json --confirm
render deploys list SERVICE_ID --output json
```

Never put secrets in command arguments, repository files or deployment logs.

## Validate the public endpoint

Replace the placeholder with the actual URL returned by Render:

```sh
curl -i https://YOUR-SERVICE.onrender.com/health
curl -i https://YOUR-SERVICE.onrender.com/mcp
```

After any free-plan wake-up, health must return 200 with only process status, and the unauthenticated MCP request must return 401. Connect a local MCP client to the public `/mcp` URL with the separate MCP_API_KEY in its Authorization header. Call get_auth_status and verify that no tool ever returns credentials.

## Add the Moodle token

1. Complete `npm run auth:browser` locally using [the supported browser SSO proof of concept](authentication.md). Microsoft authentication and 2FA stay in your own browser.
2. After live validation creates `.secrets/moodle.enc`, encode that **encrypted** file locally:

   ```sh
   node -e "console.log(require('node:fs').readFileSync('.secrets/moodle.enc').toString('base64'))"
   ```

3. In the Render service's Environment page, set TOKEN_ENCRYPTED_B64 to that value and save/redeploy. The key must match TOKEN_ENCRYPTION_KEY. The encoded ciphertext is still secret configuration: do not send it in chat or commit it.
4. Wait for a successful deployment, then call get_auth_status and compare a known course, assignment deadline and submission with Moodle. UAA may restrict token use from Render's egress IPs even if local authentication succeeds.
5. For expiry/revocation, rerun the local helper, replace the encrypted blob and redeploy. Preserve the key unless deliberately rotating both key and ciphertext together.

Do not place a token file on Render's ephemeral filesystem as the only copy. Environment-blob storage avoids file loss on restart/redeploy.

## Connect ChatGPT

Bearer mode supports clients that explicitly accept an Authorization header. ChatGPT setup uses the separately configured OAuth resource-server mode described in [chatgpt.md](chatgpt.md) and [deployment.md](deployment.md#oauth-provider-configuration). Replace the provider audience/resource examples with your actual Render HTTPS `/mcp` URL. Do not remove endpoint authentication to make ChatGPT connect.

For a Blueprint-managed OAuth deployment, update AUTH_MODE in render.yaml to oauth and configure OAUTH_ISSUER, OAUTH_JWKS_URL, OAUTH_AUDIENCE and the single-user OAUTH_SUBJECT privately. Otherwise a future Blueprint sync could reset AUTH_MODE back to bearer. Keep the Moodle credentials separate from these MCP/OAuth credentials.

Subscription eligibility, external OAuth provider setup, UAA authorization and live Moodle authentication still require validation. No background monitoring is enabled by deployment alone.

## Verified function discovery after authentication

The hosted token advertises all read functions currently used by this release: `core_webservice_get_site_info`, `core_enrol_get_users_courses`, `core_course_get_contents`, `mod_assign_get_assignments`, `mod_assign_get_submission_status`, `gradereport_user_get_grade_items`, `mod_forum_get_forums_by_courses`, `mod_forum_get_forum_discussions` and `core_calendar_get_calendar_events`. It also advertises `core_calendar_get_calendar_upcoming_view`, `mod_assign_save_submission` and `mod_assign_submit_for_grading`. `core_files_upload` was not in the list; this does not establish that the separate mobile file-upload endpoint is disabled. No upload or submission mutation was tested. Function discovery alone does not prove assignment-specific write permission.
