# Owner web app

The React workspace opens at `/` or any sidebar route. It includes sign-in,
first-run setup, approvals, agents, grants, files, keys, audit, policy, and settings.
Each route loads when opened. The old management app has been removed.

Use the sidebar on desktop. On a phone, use the tab bar at the bottom. Open
navigation shows the same screens, the theme and Sign out.
Choosing a screen closes the menu. Escape closes it and returns focus to the
menu button. Keyboard users can use Skip to content to reach the main screen.
The active screen appears in the navigation and at the top of the page.
Refresh requests the latest activity. Failed refreshes show a stale-data warning.

## Home

Home opens first. It says **Protected** when nothing is waiting, names the agent
that is knocking when something is, and says **Paused** in maintenance mode.

- **Request card.** Home loads the complete review of the oldest waiting request
  and checks every hash. Loading it adds the usual review entries to the audit log.
  **Deny** acts at once. **Hold to approve** needs a press of 0.7 seconds, with a
  pointer, Space or Enter. A shorter press does nothing. A screen reader's click
  opens a confirmation instead. Approval stays off until the review is verified.
  Use **Open the full review** for scope, notes, long content and batches.
- **Passes.** Each agent has a pass with its own colour and key shape. They come
  from the order it joined and its ID, and appear on the phone page too. They help
  you recognise an agent. They prove nothing. A pass loses its colour when the
  agent is off.
- **Last hour** marks each agent's actions in two-minute steps, from the latest
  100 activity events. **Lately** shows the newest seven rows of Activity.

**Connect an agent** makes a pass in one form. Choose Claude Code, Codex, Cursor or
another agent, name the task, and choose one folder, read or edit, and 1, 7 or 30 days.
It creates the agent, saves the folder grant, issues the token, and only then enables
the agent. The next step shows the token once, with the config to paste. The config
names a variable and never holds the token. The sheet confirms when the agent makes
its first request. If a step fails, the agent stays off. Use **Create agent** on
Agents for several folders, keys or other expiries.

Press **⌘K**, **Ctrl+K** or **/** to open search. The empty palette shows
recent files. Search by name or content, choose an author, type or change, or
open the folder and date filters. Use ↑ and ↓ to select a result, Tab to move
to the next group, Enter to open, ⌘Enter or Ctrl+Enter for Share, and Escape
to close. Agents and commands appear alongside matching files.

**Activity** groups events by day and combines nearby reads in one folder.
Filter by agent, action or folder. The URL keeps the filters, for example
`/activity?action=denied&prefix=/projects/`. Open a refusal to see its reason.
Expand **Event details** for raw fields. An eligible change offers Undo
against that exact revision. The menu links to the audit log and exports.

Open `/agents/:id` to see status, last seen, explicit grants and blocks,
files created or edited and the latest 20 activity events. **See all** opens
`/activity?agent=<id>`. **Disable agent** rejects the next request. The
five-second Undo checks the agent version and leaves cancelled work cancelled.
Use **Manage agent** for task tokens and permanent revocation.

The theme follows your system by default. Its light or dark preference is saved
in browser storage. Tokens, review data, and secret values are not saved there.
Signing out aborts requests and clears the private query cache and review data.
The Agents screen shows task tokens once in its management dialog. Closing the
dialog clears the new token. Save grant edits before enabling an agent. Grant
saves confirm the reviewed version and warn that waiting requests will be
invalidated. A version conflict keeps the form blocked until you reload grants.
View agent activity opens its filtered audit log in this workspace.
If a screen cannot load, the app clears that session and offers a reload. Sign
in again and check the queue before repeating a request.


Open your deployment URL. Sign in with the owner token set as a Worker secret. The page keeps it in memory. Reloading or signing out clears it. The app does not use cookies or browser storage for credentials. Never use this token in an agent config.

Before first use, confirm the configured URL, approval expiry, file quota, and history retention. Save the owner token in a password manager. Keep an offline backup of the encryption key and its version. Setup needs the preconfigured token. It cannot be claimed by an anonymous visitor. A lost token must be replaced through Cloudflare or Wrangler.

Create an agent. It starts disabled with no grants. Add folder grants and an expiring task token. Review them before enabling the agent. Allows add together. A block overrides a root grant. Secret “read” means use through the proxy; it does not reveal the saved value. Existing secrets can be selected in the grant editor.

A task token is shown once. Copy it into the agent's private credential settings. Issue a replacement before revoking an old token when you need rotation. Revoking an agent revokes all its tokens. It invalidates work that has not started. A request already dispatched to a service cannot be recalled.

## Files

Start at `/` or enter a folder such as `/work/`. **More files** loads the next page. Select a file to open it. **View raw** shows the revision, hash, byte count, media type, and complete byte review. Text previews stop at 1 MiB. Download the file for the rest.

- Markdown supports an outline, task lists, tables, highlighted code, math and diagrams. Raw HTML stays inert. Math and other content cannot draw outside the document column. **Load image** contacts the displayed HTTPS host only when you choose it.
- **Edit** opens Markdown up to 1 MiB. Switch between **Write** and **Preview**, then **Save** to create an owner revision. If the file changed, **Reload** shows the latest text alongside your draft. Review that text before choosing it as your new base and saving again. The workspace keeps one draft in memory with its original revision. Reopen the same file after using Back or visiting another screen to resume it. Save or copy the draft before reloading the tab or signing out.
- In a PDF, select text, search for a phrase or jump to a page from the thumbnails. Search and comparison support up to 2,000 pages. Search also limits the amount of extracted text. Download larger documents to search them locally. For images, choose a zoom level and backdrop.
- Select a CSV or TSV column to cycle through ascending, descending and original order. Expand JSON objects and arrays. Point at or tap a row to copy its path or value. A number that would display differently from the file, such as a decimal with more digits than the browser keeps, switches the preview to raw text.
- HTML opens in a sandbox with scripts, links and external resources disabled. Downloads preserve the original bytes.

Use **Share** beside a file or folder, or on the current folder. Choose **Can read**, **Can edit** (includes delete), **Blocked** or **No access**. Removing a direct rule leaves inherited allows in place. Block the resource to override them. **Lock file** stops all agents and keeps their rules for later. Owners retain access. A stale version requires a reload.

Each write creates a revision. New lockers let agents change files within their grants. On any folder, **Ask before delete or overwrite** requires owner review for both operations below that folder. An inherited rule stays in force until changed at its source. Upgraded lockers keep both rules at the root.

Upload a new file at an exact path, up to 10 MiB. Creation rejects any existing path, including a tombstone. To replace content, select the file and choose **File actions → Replace file**. The form keeps that exact revision as its precondition. Confirmation names the path, old revision and hash, and the new size and hash. A changed revision causes a conflict. Browse again and review the new revision before trying again.

**File actions → Delete file** asks for confirmation of the exact revision and hash. It leaves a tombstone.

### Compare and restore

Select the version count to open the timeline. Each row shows who published the version, when, and the change in bytes. Select a row to compare it with the previous retained version. Use **Compare with** to choose a different one. Inspect line and word changes, view images side by side or jump to changed PDF pages. Download individual versions for large changes or unsupported formats.

**Restore this version** immediately creates a new owner revision with the selected bytes. The server checks the current path revision, including a tombstone, and records the restore in the audit log. If the path changed, reload the file and check the timeline again. Earlier versions keep their retention deadlines. Select one to see when it stops being restorable. Expired content cannot be restored. Keep a separate backup.

## Keys and settings

Enable **Settings → Keys (advanced)** to reveal Keys and Key requests. This owner setting starts off unless the upgrade found an existing key. Turning it off invalidates waiting work and preserves saved credentials. Keys lets you create a key, replace its value or policy, and disable it. Choose either a Bearer token in Authorization or a plain key in one supported custom header. Enter exact public hosts, one per line. Subdomains need their own entries. Wildcards, URLs, paths, and ports are rejected.

The value field is cleared on submission, including a failed request. Saved values never return to the form. Leave Replacement value empty to keep the current key while changing policy. The editor keeps the displayed version. Use Reload secret after a version conflict. Saving stays blocked until reload. The cards show policy and value versions, enabled state, exact hosts, granted agents, and grant expiry. Use history opens the audit filter for that secret. Edit grants in Agents. Saving or disabling a secret invalidates waiting requests.

Settings → Safety lists added review rules. Choose Extra approval rules to gate reads, writes, replacements, deletes, file listings, or secret metadata listings. Every proxy send still requires approval. Scope file rules to a folder or all folders. Scope secret-list rules to one named secret or all granted secrets. Remove extra rules to stop requiring that extra review. Rules cannot grant access or remove mandatory gates.

Settings lets you change the default approval expiry, file quota in bytes, and file history retention. Expiry is 1–60 minutes. Retention is at least seven days. These defaults apply to new requests and later file changes. Existing revisions show their saved deadlines. Current, retained, and staged bytes all count toward quota. A lower quota can block new uploads.

Policy and Settings share one configuration version. Each save uses the version shown when the form loaded. A conflict leaves the edit in place. Use Reload policy or Reload settings to discard the edit and load the current version. Saving either invalidates pending and ready actions. It cannot recall dispatched sends. A failed submission keeps its idempotency key for a retry with the same input in this tab.

Maintenance mode in Settings stops protected calls and scheduled work. Settings stays available so you can turn it off. Settings also points to [operations](operations.md) and [deployment](deploy.md) instructions for backups and keys. Owner tokens and storage encryption keys stay in Worker secrets. They have no browser editing form. Storage re-encryption and a verified backup/recovery drill remain release work. Sign out of this locker clears the same private state as the sidebar’s Sign out button.

Settings → Remote notifications sends a message when an agent needs approval. Choose Telegram, ntfy or a webhook. Saved details are encrypted and never shown again. Use Send test to check one. The switch turns a channel off and stops links it already sent. See [remote approvals](remote-approvals.md).

Approvals wait in the app. They expire if nobody reviews them. A native iOS app is future work.

Select a request to load its complete review. Nothing starts selected. The app verifies the action digest and any body or file hash before enabling Approve. Replacement review loads the whole proposed file, up to 10 MiB. For UTF-8 replacements up to 256 KiB combined, it verifies the previous revision and shows the changed lines first. View raw keeps the entire proposed file available. Larger and binary replacements open the raw view. Text wraps or scrolls. Large files use numbered, expandable sections so the page stays responsive. Every section is available, including the final bytes. Binary bytes appear as base64. Control and direction characters appear as escaped codes. Downloads preserve the original bytes. The stored credential is represented by a named placeholder.

You can approve or deny one request, or explicitly select up to 20. Each member has its own digest and result. A changed or expired member can fail while others succeed. Approval permits execution. It does not mean execution succeeded. Use the history filter and audit log to check the result. Investigate an unknown send at the destination before submitting it again.

Activity refreshes every five seconds. It slows to 15 seconds after a minute without input. It pauses when the tab is hidden. Returning to the tab refreshes it. A warning appears after 30 seconds without a successful refresh when requests fail.

The audit view filters by time, agent, token, operation, file path or folder prefix, secret name, host, decision, outcome, request ID, and action ID. Use an action ID to see its timeline. Routine dashboard reads and polls are hidden by default. They remain in the log. Export downloads all matching history as JSONL or CSV. The export uses the current filters and a fixed event boundary. CSV cells escape formula prefixes.

Audit metadata is kept indefinitely. The overview shows the latest event number and an estimated metadata size. The estimate samples the most recent 100 entries; it is not a Cloudflare billing figure or a full database size. Polling does not scan all retained audit rows. File usage includes retained and staged bytes.

The app provides setup, agents, tokens, grants, files, keys, policy, settings, approval review, activity, and audit views. Named-agent connection checks, fresh-account deployment checks, and backup/recovery checks remain unfinished. See the [documentation index](README.md) for the current gaps.

## Owner routes

All routes below start with `/api/v1/owner/`. Send the owner token only in the Authorization bearer header. JSON responses include a request ID. Responses and downloads use `Cache-Control: no-store`. Requests from another origin are rejected.

| Route | Method | Purpose |
| --- | --- | --- |
| `session` | GET | Authenticate and read setup defaults/state. |
| `setup` | POST | Confirm `approval_ttl`, `quota_bytes`, and `retention_ms`. Requires an Idempotency-Key. |
| `overview` | GET | Activity after `cursor`, pending count/version, and usage estimates. |
| `agents` | GET, POST | List metadata or create a disabled agent. |
| `agents/:id` | PATCH | Change name, description, or status. Revocation is permanent. |
| `agents/:id/files` | GET | Page live files this agent created or edited. |
| `agents/:id/tokens` | POST | Issue a task token with a label and optional `lifetime_ms`. |
| `agents/:id/tokens/:tokenId` | DELETE | Revoke a task token. |
| `agents/:id/grants` | GET, PUT | Read or replace folder allows and key grants with `expected_version`. |
| `agents/:id/access` | GET | Inspect explicit file and folder rules. |
| `access` | GET, PUT | Read or update [Share](http-api.md#share-a-file-or-folder). |
| `files` | GET | Browse current files and tombstones with `prefix` and `cursor`. |
| `files/metadata?path=…` | GET | Check the current revision before editing. |
| `files/search` | GET | [Search](file-api.md#search) or get recent files. |
| `files/reindex` | POST | [Backfill one file](operations.md#search-backfill). |
| `files/content?path=…` | GET, PUT, DELETE | Download, conditional upload, or confirmed exact-revision delete. |
| `files/revisions?path=…` | GET | Retained revisions and their restore deadlines. |
| `files/revisions/:id/content` | GET | Download retained bytes. |
| `files/restore` | POST | Restore `source_revision` with `expected_revision`. |
| `secrets` | GET, POST | List metadata or create a key and policy. |
| `secrets/:id` | PUT | Replace value and/or policy with `expected_version`. |
| `secrets/:id/disable` | POST | Disable use with `expected_version`. |
| `policy` | GET, PUT | Read or replace extra rules with `expected_version`. |
| `settings` | GET, PATCH | Read or change non-secret settings with `expected_version`. |
| `notifications` | GET | List channels with their state and last result. Saved details are never returned. |
| `notifications/:kind` | PUT, DELETE | Save or remove `webhook`, `telegram` or `ntfy` with `expected_version`. |
| `notifications/:kind/test` | POST | Send one test message. |
| `audit` | GET | Read filtered events, newest first, up to 100 per page. |
| `audit/export` | GET | Stream matching events as `format=jsonl` or `format=csv`. |

Use `feed=true` for activity outcomes and `action` for `read`, `write`, `list`,
`search`, `delete`, `denied`, `changes` or `approvals`. The UI maps its `agent`
filter to `agent_id` on the API.

Audit filter keys are `from` and `to` (Unix milliseconds), `agent_id`, `token_id`, `operation`, `path`, `prefix`, `secret`, `host`, `decision`, `outcome`, `request_id`, and `action_id`. Use `include_routine=true` to include routine reads. `cursor` is the event ID returned as `next_cursor`. Do not carry a page cursor into a full export unless you want only older events.

Setup commits its settings and audit event together. Its retry receipt is permanent. The same key and settings return the saved result. A changed input conflicts. A different key after setup conflicts. Setup does not change Worker secrets or regenerate keys. Approval routes and states are described in [Approvals and proxy](approvals-and-proxy.md).

The file form sends `If-None-Match: *` for creation. Replacement sends an exact `If-Match` and `X-Confirm-Content-SHA256`. Delete sends the same exact revision in `If-Match` and `X-Confirm-Revision`. See the [file API](file-api.md) and [HTTP API](http-api.md) for complete inputs, versions, and retry behavior. All management calls use owner HTTP routes.

## Local checks

Run `npx playwright install chromium` once before browser tests. Run `npm test` for all tests or `npm run test:browser` for the owner browser checks. They serve a bundled Worker on loopback, use real local D1/R2, and stop the runtime and browser afterward. Coverage includes file upload/replacement/download/delete/restore, stale file revisions, hidden saved secret values, secret policy/value updates and disable, scoped policy and settings saves, version conflicts, sign-out clearing, and the full approval flow. The tests create only disposable local credentials. No Cloudflare account is needed.

Every flow runs in Chromium at 1280px and 390px, in light and dark. Shell checks
cover keyboard navigation, menu focus, theme changes, route loading, browser
history, and an open review expiring. Approval checks include complete 10 MiB
content, digest failures, batch conflicts, polling, and late responses after
sign-out.

Run `npm run screenshots:search` for the 12 [Phase 1 captures](screenshots/phase1-search/).
The script checks layout shift, overflow, visible primary actions and sample data.

Run `npm run screenshots` to regenerate the 12 [Phase 0 captures](screenshots/phase0/)
from seeded sample files. Browser tests save a separate gallery in
`test-results/owner-gallery/`. Main screens use
the full page. Dialogs use the viewport. Filenames
include the screen, theme, and width, such as `files-dark-390.png`. It captures
sign-in, setup, the workspace screens, complete review, confirmation,
agent grants, file history, expired review, and the phone menu. It waits for
loaded data and checks page overflow. Screenshots use local sample data and
never capture issued tokens or entered secret values. They are review artifacts;
the suite does not compare them against pixel baselines.
