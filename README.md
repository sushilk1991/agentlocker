# Agent Locker

Files and keys for one person running several AI agents.

Give each agent its own login. Share a folder or a single file. Lock a file
to stop all agents. Each write creates a revision, and deleted files can be
restored while history is retained. Turn on **Ask before delete or overwrite**
for folders that need review. Existing lockers keep review enabled at the root.
**Settings → Keys (advanced)** enables the proxy. Every send needs approval.

Each owner runs a separate Cloudflare Worker with D1 and a private R2 bucket.
There is no shared service or inbox. The code and docs use the [MIT license](LICENSE).

This is a work in progress. The file API, approvals, encrypted secrets proxy,
owner web app, remote MCP server, SDK, and CLI have local tests. The app includes
file history and restore, secret management, policy, settings, and approval review.
The workspace opens in [Files](docs/owner-web-app.md#files). Read and edit
Markdown, search a PDF, inspect a table or compare two versions. See the
[reader screenshots](docs/screenshots/phase1-viewers/). Use Share to manage
access and Activity to review requests and inspect the audit trail. Open an
agent to see its access, files and recent activity, or disable it immediately.
Press **⌘K** or **Ctrl+K** to [search files](docs/file-api.md#search) by path,
text, author or date. After upgrading, [backfill the search index](docs/operations.md#search-backfill)
to make existing file contents searchable.
Use the sidebar on desktop or the navigation button on a phone. The app follows
your system theme. You can choose light or dark in the navigation. A warning
appears when activity is stale.
Deployment scripts and a local smoke check are included. A fresh-account
Cloudflare deployment check is still needed.
See [PROGRESS.md](PROGRESS.md).

## Deploy your own

You need a Cloudflare account with permission to create Workers, D1, and R2.
Enable R2 first. Its subscription checkout may require payment details, even
when your use fits the free allowance. See [Cloudflare's R2 setup guide](https://developers.cloudflare.com/r2/get-started/).

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/sushilk1991/agentlocker)

1. Click the button. Connect GitHub and choose your Worker and storage names.
2. Fill in `OWNER_TOKEN` with `openssl rand -hex 32` output. Fill in
   `LOCKER_ENCRYPTION_KEY` with separate `openssl rand -base64 32` output.
   Run these commands on a private terminal. Save the token in a password
   manager. Keep an offline copy of the encryption key and its version, `1`.
3. Confirm the commands, including `npm run deploy`. Cloudflare provisions D1
   and R2. The script applies migrations, deploys, and sets the assigned origin.
4. Open the printed URL. Sign in with the owner token and confirm setup defaults.
5. Create a disabled agent, grant a narrow folder, issue a task token, then
   review its grants and enable it. Keep the web app open for approvals, or turn on
   **Settings → Remote notifications**.

The [deployment guide](docs/deploy.md) covers terminal login, safe retries,
and the opt-in smoke test. Fresh-account button deployment remains unverified.

## What an agent can do

- List, search, read and write within file and folder permissions.
- Request deletion of one exact file revision.
- Use a named key to send an HTTPS request to an allowed host.
- Poll its own requests and fetch retained results.

Saved provider keys stay inside the Worker. Agents never retrieve their values.
The Worker decrypts a key, adds it to the outgoing request, and records the
result. All sends need review, including GET and HEAD. The allowed service
receives the key, so only allow hosts you trust.

Read, write, and delete permissions are separate. Allows add together.
A block on any matching path wins over all allows.
An agent cannot change its grants, approve its own requests, or edit the audit
log. Owners can revoke one agent without replacing every agent's credentials.

Approvals persist until decided or expired. The default deadline is 15 minutes.
Review them in the web app. You can also get a message in Telegram, ntfy or your
own webhook. Its link opens the request on your phone. Opening it decides
nothing. See [remote approvals](docs/remote-approvals.md). A native iOS app is future work.

Agent Locker controls access through its interfaces. It cannot stop an agent
from using a key or file it already has elsewhere. Remove direct copies of
protected keys from agent configs and environments. Move protected file access
and service calls through the locker. Use separate upstream credentials with
the narrowest permissions the service supports.

## Connect an agent

Choose **Connect an agent** on Home. Pick the client, a narrow folder such as
`/notes/`, and how long the pass lasts. The sheet makes the agent, shows its token
once, and gives you the config. For several folders or keys, use **Create agent**.
Save its token in the agent runtime's private credential settings. Never give
an agent your owner token, encryption key, or Cloudflare credentials.

The CLI can check a token and print the MCP config for Claude Code, Codex or
Cursor. It changes no files unless you add `--write`:

```sh
agentlocker connect --client claude
```

See [connect](packages/cli/README.md#connect-a-client) for options.

| Interface | Start here |
| --- | --- |
| Remote MCP | Streamable HTTP at `/mcp`, with an agent bearer header on every request. [Tools and connection example](docs/mcp.md). |
| HTTP | Bearer-authenticated routes under `/api/v1`. [Routes and examples](docs/http-api.md). |
| CLI | Build from source, then run `node packages/cli/dist/index.js`. [Commands and exit codes](packages/cli/README.md). |
| TypeScript | Fetch client with no runtime dependencies. [SDK examples](packages/sdk/README.md). |

Use the same scoped agent identity across interfaces. There is no MCP OAuth flow
in v1. A client must support remote Streamable HTTP with bearer headers, or use
HTTP or the CLI. Manual checks for named coding and personal agent clients are
still pending. The SDK and CLI have not been published to npm.

Pending means the action is waiting. It does not mean the file changed or the
request was sent. Approval and execution are separate. An `unknown` send may
have reached the service; check there before sending again. Never retry it
automatically. [States, retries, and limits](docs/approvals-and-proxy.md).

## Work on the code

Use Node 20.19 or newer and npm. From a clean checkout:

```sh
npm ci
npx playwright install chromium
npm run typecheck
npm test
npm run test:mcp
npm run test:browser
npm run build
```

`npm test` includes unit, local D1/R2 integration, and browser tests. The MCP
check uses the real official client against a disposable local Worker. The build
command bundles the Worker and checks it in local Miniflare. These commands do
not deploy. Chromium may need
system libraries on a fresh Linux machine.
`npm run test:browser` runs the Chromium flows at 1280px and 390px in light and
dark. The gallery goes in `test-results/owner-gallery/`. Recreate the
[Phase 0 screenshots](docs/screenshots/phase0/) with `npm run screenshots`.
Run `npm run screenshots:search` for the [Activity, agent and search gallery](docs/screenshots/phase1-search/).

See [local development](docs/development.md) for running your own local locker.
Read [AGENTS.md](AGENTS.md) before changing the code.

## Read more

- [Documentation index](docs/README.md) and [agent reading index](llms.txt).
- [Owner app](docs/owner-web-app.md): agents, grants, approvals, live activity, audit export.
- [File API](docs/file-api.md): revision checks, history, and restore.
- [Approvals and secrets proxy](docs/approvals-and-proxy.md): exact review and secret use.
- [Operations](docs/operations.md): upgrades, lost tokens, key rotation, and backup limits.
- [Research](docs/research.md): the problems behind the design, with source links.
- [Requirements](docs/requirements.md): the release contract; some work remains.

Keep separate backups. Retained revisions and an audit export do not back up
the whole locker. Local tests do not replace a deployed smoke test or a restore
drill. A local smoke run does not verify Cloudflare deployment or recovery.
