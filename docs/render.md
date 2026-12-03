# Deploy to Render

Render is the selected hosting target. The root `render.yaml` defines one Docker web service, health check `/health`, and private application credentials. No service has been created or deployed yet. The Render CLI is not authenticated in this environment, and no Git repository/remote is configured for this workspace.

## Deployment configuration

The Blueprint uses the existing Dockerfile, Oregon region, port 10000, and the free compute plan for initial evaluation. Render's [free services](https://render.com/docs/free) sleep after 15 minutes without inbound traffic and can take about a minute to wake. Choose an always-on paid compute plan before relying on prompt deadline checks or background callers. Keep a single instance for this personal service. No database or persistent disk is needed: the encrypted Moodle token can be stored in a private environment variable.

The application uses Render's [RENDER_EXTERNAL_URL](https://render.com/docs/environment-variables) as its public URL automatically when PUBLIC_URL is unset. For a custom domain, explicitly set PUBLIC_URL to that HTTPS origin. Do not import the complete local `.env` into Render: its development PUBLIC_URL would override the platform URL. Add only the named production secrets below.

The Blueprint configures `autoDeployTrigger: checksPass` so subsequent application deploys wait for GitHub checks. Render Blueprint syncs are a separate mechanism; review infrastructure changes before pushing them. Initial deployment and secret changes still require observing Render's successful deploy state.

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

1. Complete `npm run auth` locally using [the supported browser SSO proof of concept](authentication.md). Microsoft authentication and 2FA stay in your own browser.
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
