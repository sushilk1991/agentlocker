# Drive for Agents: Phase 0 design

Status: proposal, 18 Dec 2026. "Drive for Agents" is a working name. §9 (Access model) is the
single source of truth for every later implementation chunk. Where this document and
`docs/requirements.md` disagree, this document is the newer decision. The chunk that ships a
behavior updates `requirements.md`, `AGENTS.md`, README, `llms.txt`, `docs/` and
`docs/mcp-tools.json` in the same change.

**Changes from the current release:**

| Today | Phase 0 | Where |
| --- | --- | --- |
| Folder allows only. No deny overrides. | Allow and deny rules on folders or single files, plus file locks. Deny always wins. | §9 |
| Every agent delete and replacement needs approval. | Agents write and delete freely inside what is shared. Every write is a version. Approval is opt-in per folder. Existing lockers keep "ask everywhere" on after migration. Proxy sends still always need approval. | §8, §9.13 |
| A permission failure returns 404 `not_found_or_not_allowed`. | 403 `access_denied` is decided before any file lookup. 404 `not_found` only when the agent is permitted. Existence still does not leak. | §9.7 |
| The secrets proxy has its own nav item. | It moves to Settings > Keys (advanced), off by default. Backend and tests stay. | §8 |
| Canonical paths: reject, never repair. | **Unchanged.** | §9.2 |

---

## 1. Product

Your AI agents (Claude Code, Codex, Cursor, ChatGPT, custom) share one private drive. You can
see every change they make. For each agent, file and folder, you decide who can touch what.

1. **Calm by default.** On a normal day the owner opens Files and reads. Nothing asks for
   attention unless the owner asked to be asked.
2. **Control is one action away from anything.** Share, Turn off, Lock and Undo are reachable
   from every place a file or agent appears.
3. **Every claim is real.** No sample data, logos, quotes or numbers we did not measure, in the
   app or on the landing page.

## 2. Information architecture

Navigation: **Files · Agents · Activity · Settings**, with a ⌘K search field above them. At 1024px
and wider this is a 224px sidebar. Below 1024px it becomes a 48px top bar with a sheet. No route
is deleted:

| Route | Phase 0 |
| --- | --- |
| `/` | Redirects to `/files`. It currently redirects to `/approvals`. |
| `/files`, `/files/*` | Files. The path is in the URL, so deep links and the back button work. |
| `/agents`, `/agents/:id` | Agents |
| `/activity` | Activity (new) |
| `/approvals` | Activity, filtered to "Needs you" |
| `/audit` | Activity with "Event details" open. Existing filters map to query parameters. |
| `/policy` | `/settings#safety` |
| `/secrets` | Settings > Keys. When Keys is off, it shows one line and a "Turn on in Settings" link. |
| `/settings` | Settings |

## 3. Surfaces

Each surface has at most one filled accent button visible at a time (§7).

### 3.1 Files

**Purpose:** Read what your agents wrote, and control who can touch it.

**Layout at 1280px:** Sidebar 224px | list 360px | reader (fills the rest).
- **List header:** a breadcrumb, where each segment is a button, and **Share**.
- **Rows** (36px): icon, name, and right-aligned meta ("Codex · 3m"). A lock icon marks a locked
  file. A people icon marks an item with explicit sharing. Folders come first, then A–Z. The
  owner can switch the sort to Modified.
- **Reader:** a title row (name, "Edited by Codex · 3 min ago", "12 versions"), then the content:
  - Markdown is rendered.
  - PDFs are rendered.
  - Text is shown in mono.
  - Images are shown inline.
  - Any other type shows metadata and Download.
- **Reader overflow (…):** Download, View raw, Versions, Lock, Delete.
- **Versions mode:** replaces the reader body. It lists versions (author, time, +added −removed).
  Selecting one shows a unified diff against the previous version, with word-level highlights.
  In this mode, **Restore this version** becomes the primary action and Share becomes
  secondary.

**Layout at 390px:** One column. Tapping a row pushes the reader full screen, with Back at the
top left and Share in the top bar. Versions opens as a full-screen sheet.

**Primary action:** **Share**. It applies to the selected item, or to the current folder when
nothing is selected.

**Empty states:**
- **Empty locker:** "No files yet" / "Files your agents write appear here." The secondary button
  is "Connect an agent".
- **Empty folder:** "This folder is empty."
- **No selection:** "Select a file to read it."

**Rendering:** All content is untrusted because agents wrote it.
- **Markdown:** CommonMark plus GFM tables and task lists. Raw HTML is stripped. Links get
  `rel="noopener noreferrer"` and show their URL on hover. Remote images load only on click.
- **PDF:** pdf.js, in its own lazy chunk.
- **Text over 1 MiB:** shows the first 1 MiB, then "Download to see the rest".
- **Reading width:** 720px maximum.

**Shortcuts:**

| Key | Action |
| --- | --- |
| ↑ / ↓ | Move the selection |
| ↵ | Open |
| ⌘↑ | Parent folder |
| S | Share |
| V | Versions |
| L | Lock or unlock the file |
| ⌘⌫ | Delete (asks to confirm) |
| Esc | Close the panel |

### 3.2 Agents

**Purpose:** Connect agents, and turn any one of them off instantly.

**Layout at 1280px:**
- **List** (360px). Each row shows:
  - the client icon and name
  - an **On/Off switch**
  - the last activity ("Wrote /notes/plan.md · 2m")
  - "Token expires in 5 days · Renew" when under 7 days remain
- **Detail panel**, top to bottom:
  - **Access:** this agent's rules, each with the share select. "Add access" opens a folder
    picker.
  - **Connection:** token prefix and expiry, and **Renew token**.
  - **Recent activity:** the last 20 events, with "See all" opening Activity filtered to this
    agent.
  - **Revoke agent:** permanent, with a confirmation that states the effect.

**Layout at 390px:** The list pushes to the detail panel.

**Primary action:** **Connect agent**. This is a 3-step dialog, 520px wide (a sheet at 390px).
The target is under 60 seconds:

1. **Name and client.** One text field and a segmented choice: Claude Code, Codex, Cursor,
   ChatGPT, Other MCP, or HTTP/SDK.
2. **Access.** The default is "Its own folder `/<slug>/`: Can edit". The other choices are
   "Everything (`/`)" (with a broad-access warning), "Choose folder…", and "Nothing yet". The
   slug is the lower-cased name: characters outside `a-z0-9` become `-`, runs collapse, and it
   is trimmed to 64 characters. A collision gets `-2`.
3. **Connect.** Shows a client-specific snippet with the token embedded and a Copy button. The
   token is shown only once. Under it, a live line reads "Waiting for the first request…" until
   any audit event from this token appears in the overview poll. It then reads "Connected.
   First request 4 s ago." The primary button is **Done**.

The dialog creates the agent **enabled**, because the owner chose it explicitly. The API default
stays disabled. Verify each snippet's syntax against that client's current docs before shipping,
and cover each snippet with a test. Name a client in the UI only after its snippet passes.

**Kill switch:** The switch takes effect immediately, with no confirmation. A toast reads "Codex
is off. Its next request will be refused." with Undo for 5 s. The header overflow menu has
"Turn off all agents", which runs as one D1 batch.

**Empty state:** "No agents yet" / "Connect Claude Code, Codex, Cursor or any MCP client. It
takes about a minute." The primary button is "Connect agent".

**Shortcuts:**

| Key | Action |
| --- | --- |
| N | Connect agent |
| ↑ / ↓ | Move the selection |
| ↵ | Open |
| T | Turn the selected agent on or off |
| Esc | Close |

### 3.3 Activity

**Purpose:** See everything every agent did, and undo any change.

**Layout at 1280px:** A feed (760px maximum) and a detail panel that opens on selection.
- **Feed:** grouped by day. Each row reads "*Agent* *verb* *object* · time".
  - **Verbs:** created, edited (+a −d), deleted, restored, moved.
  - **Reads:** collapsed per agent per 10-minute window, for example "Codex read 14 files in
    /proj/".
  - **Refusals:** "Codex was refused /private/plan.md", with a label: Not shared, Blocked,
    Locked, or Agent off.
- **Filters:** Agent, Folder, and Type (Changes, Reads, Refused, Approvals).
- **Needs you:** appears at the top only when approvals are pending. Approve and Deny are
  secondary buttons. Complete review stays in the detail panel and is bound to the digest, as
  it is today.
- **Detail panel:** the diff for edits, then metadata. Raw event fields sit under "Event
  details". JSONL/CSV export is in the overflow menu.

**Layout at 390px:** The feed pushes to the detail panel.

**Primary action:** **Undo**, on the selected change:
- An edit restores the previous version.
- A delete restores the file.
- A create deletes the file, after confirmation.

Undo is disabled, with the reason shown, once the version has left history.

**Empty state:** "Nothing yet" / "Every read, change and refused request from your agents will
be listed here."

**Shortcuts:**

| Key | Action |
| --- | --- |
| ↑ / ↓ | Move the selection |
| ↵ | Open |
| U | Undo (asks to confirm) |
| F | Filter |
| Esc | Close |

### 3.4 Search (⌘K)

**Purpose:** Find any file, agent or command by name or content.

**Layout:** An overlay 640px wide, 15vh from the top, with a 48px input. Up to 8 results are
visible, in groups:
- **Files:** name, the path in muted text, and a content snippet with `<mark>`.
- **Agents**
- **Commands:** "Share …", "Turn off Codex", "Lock spec.md", "Connect agent".

At 390px it is a full-screen sheet.

**Primary action:** Open the highlighted result (↵).

**Empty states:**
- **No query:** the 5 most recent files and "Search names and text in Markdown and text
  files."
- **No results:** "No matches for "q"."

**Scope in Phase 0:** File names, plus the text of Markdown and text files. PDF text comes later.
Agent search uses the same index, filtered by §9.6. **Verify first:** before committing to D1
FTS5, confirm that `CREATE VIRTUAL TABLE … USING fts5` works in local Miniflare, and check how
`wrangler d1 export` handles virtual tables (this affects backups).

**Shortcuts:**

| Key | Action |
| --- | --- |
| ⌘K, Ctrl K or / | Open |
| ↑ / ↓ | Move the highlight |
| ↵ | Open the result |
| ⌘↵ | Share the highlighted file |
| Tab | Next group |
| Esc | Close |

### 3.5 Settings

**Purpose:** Locker-wide defaults. Nothing here is needed day to day.

**Layout:** One 640px column. Each section has an anchor:
- **General:** theme, and single-key shortcuts on or off. The toggle meets WCAG 2.1.4.
- **Safety:** folders with "Ask before delete or overwrite", and **Add folder**. Old read or list
  approval rules appear here too.
- **History:** keep old versions for 7, 30 or 90 days. This sets `retention_ms`.
- **Storage:** a usage bar and the quota.
- **Keys (advanced):** a switch, off by default. When on, the current Keys screen, key requests
  and host lists appear here.
- **About:** app version, schema version, and origin.

**Primary action:** None, by design. Each control saves itself and shows "Saved" inline. On a
version conflict it shows "Changed elsewhere. Reload."

**Safety empty state:** "Agents can change and delete files inside what you share. Every change
is kept, so you can undo it. Turn on asking for folders that matter."

### Global shortcuts

| Key | Action |
| --- | --- |
| 1–4 | Files, Agents, Activity, Settings |
| ⌘K | Search |
| ? | Shortcut sheet |
| Esc | Close the top layer |

Single-key shortcuts never fire while focus is in a text field, and Settings can turn them off.

## 4. Share sheet

**Opened from:** the Files toolbar (S), a row's context menu, the reader header, a ⌘K command,
and Agents > Access.

**Layout:** A 480px dialog (a bottom sheet at 390px).
- **Header:** "Share *name*", with the path in muted text below.
- **Rows:** one per agent that is not revoked: icon, name (with an "Off" badge when disabled),
  one line of effective access, and the select.
- **Footer switches:**
  - **Lock file** for files.
  - **Ask before delete or overwrite** for folders.
- **Done** is the primary button.

Each change applies immediately as one owner API call. The row shows "Saved". On failure it
reverts and shows the reason.

### Select options and exact rule mapping

All writes touch only the row for (this agent, exactly this resource). Nothing is copied to
children or parents.

| UI choice | Description shown | Rows at (agent A, resource R) after the change |
| --- | --- | --- |
| **Can edit** | Read, create, change and delete. Every change is kept. | one `allow` row with read=1, write=1, delete=1 |
| **Can read** | Open and search. No changes. | one `allow` row with read=1, write=0, delete=0 |
| **No access** | Nothing set here. | none (A's row at R is deleted) |
| **Blocked** | No access here, even if a parent folder allows it. | one `deny` row (all bits 0) |
| Lock file: on | No agent can open, change or see this file. | one `deny` row with `agent_id` NULL at R. Agent rows stay, so unlocking restores sharing. |
| Lock file: off | | the lock row at R is deleted |
| Ask before delete or overwrite: on | Agents wait for your approval. | `approval_rules` rows `file.delete` and `file.replace` with prefix R |
| Ask before delete or overwrite: off | | those two rows are deleted |
| Row menu "Expires…" | 1 hour, 1 day, 7 days, Never | `allow.expires_at`. Only Can read or Can edit can expire. |

### What the select shows

- **The explicit row at R:**
  - read+write+delete shows **Can edit**.
  - read only shows **Can read**.
  - `deny` shows **Blocked**.
  - Any other allow (legacy write-only, for example) shows a disabled entry, "Custom (write
    only)". Choosing another option replaces it.
- **The effective line** comes from the evaluator (§9.3) for R. Examples: "Can edit, from
  /proj/", "Blocked by /proj/", "Locked", "Agent is off".
- **Options that would change nothing are disabled.** If A inherits Can edit from an ancestor,
  Can read at R would change nothing, because allows add up. It is disabled with the hint
  "Inherits Can edit from /proj/. Choose Blocked to stop it here." No access stays available,
  because it clears the explicit row.
- **When the file is locked,** agent rows are dimmed with the hint "Locked. No agent can open
  this file." The selects stay editable.
- **When a parent folder asks first,** the Ask switch shows on and disabled: "On from /proj/".
  Approval rules add up like allows.

**Limitation (deliberate):** Deny is all-or-nothing. "Read-only on one file inside a folder the
agent can edit" cannot be expressed. Restructure the folder or lock the file.

**Owner API:**
- `GET /api/v1/owner/access?resource=<canonical>` returns `ShareState`.
- `PUT /api/v1/owner/access` takes an `Idempotency-Key` header and a `ShareRequest` body
  (§9.9). It runs as one D1 batch:
  1. the `expected_version` check (`changedOne`)
  2. row deletes and inserts
  3. approval-rule rows
  4. the `config_version` bump
  5. invalidation of pending and ready actions (existing `invalidateStatements`)
  6. one audit event per change: `access.share`, `access.lock`, or `policy.update`
- `GET /api/v1/owner/agents/:id/access` returns that agent's rules.
- The existing `GET`/`PUT /agents/:id/grants` stay as a compatibility shim. They read and replace
  only that agent's `allow` rules on folder resources. They never touch denies, locks or file
  rules.

## 5. Landing page (one screen)

**Build:** A separate static entry (`site/index.html`, a Vite multi-page input). No React. At
most 2 KB of JS (the copy buttons) and system fonts. It is not served by lockers.

**At 1280×800, above the fold:**
- **Top bar** (56px): the wordmark on the left. Docs and GitHub as text links on the right.
- **Left column** (560px):
  - **H1:** "A shared drive for your AI agents."
  - **Subhead:** "Your agents read and write files in one place. You see every change, and you
    decide which agent can touch what."
  - **Set up your locker:** the only primary button. It links to `docs/deploy.md`. Use a
    "Deploy to Cloudflare" button only after the fresh-account deploy test passes; PROGRESS
    lists that test as open.
  - **Three claims,** each a 16px icon, a 14px semibold title and one muted line:
    1. **Every change is kept.** Each write is a new version. See the diff and restore it. You
       choose how long history lasts.
    2. **Share like a drive.** Per agent and per file or folder: Can read, Can edit or Blocked.
       Turning an agent off applies to its very next request.
    3. **Connect in a minute.** One URL and one token over MCP or HTTP.
- **Right column:** one **screenshot slot**, 640×400 (16:10). It holds a real capture of Files
  with the Markdown reader and the share sheet open.
  - Use `<picture>` with light and dark sources (`prefers-color-scheme`), AVIF plus a PNG
    fallback, and explicit `width`/`height`.
  - Set `fetchpriority="high"` and write alt text that says what it shows.
  - Until a real capture exists, the slot is an empty bordered box reading "Screenshot coming
    soon". Never use a mock.

**Below the fold:**
- **"Connect in 60 seconds",** in three numbered steps with copy buttons:
  1. Deploy your locker to your Cloudflare account.
  2. In the locker, open Agents, choose **Connect agent**, and copy the command.
  3. Paste it into your agent. Use placeholders only, for example
     `claude mcp add --transport http locker https://<your-locker>/mcp --header "Authorization: Bearer <token>"`.
     Verify this syntax against the client's docs at build time.
  - An optional real screen recording (60 s at most): muted, captioned, `preload="none"`,
    with a poster frame. It plays on click and never autoplays.
- **Footer:** "Runs in your own Cloudflare account. MIT licensed." · GitHub · Docs · Pricing
  (placeholder: "Pricing is not decided yet.") · Privacy (placeholder) · Terms (placeholder).
  Placeholder pages are `noindex` until they are written.

**At 390px:** The same order in one column: H1 (32/36), subhead, CTA, screenshot, claims,
connect steps, footer.

**Never:** logos, testimonials, "trusted by", star counts, usage metrics, or invented quotes.

## 6. Visual system

The current UI uses ten font sizes and green-tinted neutrals. Phase 0 replaces both with the
scales below. Existing CSS variable names in `web/src/style.css` are kept, so components
change values, not names.

### Type

**Font stacks:**
- **Sans:** `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`. Remove `Inter` from the
  front of the stack: rendering should not depend on whether a font happens to be installed,
  and with no web font to load there is no FOUT and no layout shift.
- **Mono:** `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace`, at 0.93em
  of its context.
- **Weights:** 400, 500 and 600 only.
- **Numbers:** `font-variant-numeric: tabular-nums` for sizes, times and counts.

**Scale.** Running text uses only two sizes, 14 and 16:

| Token | Size / line height | Weight | Use |
| --- | --- | --- | --- |
| `--text-label` | 12 / 16 | 500 | Badges, `<kbd>`, counts. Never sentences. |
| `--text-ui` | **14 / 20** | 400, 500 | **Body 1:** all app UI, tables, forms, menus |
| `--text-read` | **16 / 26** | 400 | **Body 2:** the Markdown reader and landing body |
| `--text-heading` | 16 / 24 | 600 | Section, dialog and reader h3 headings |
| `--text-title` | 20 / 28 | 600 | One page title per screen; reader h2 |
| `--text-title-lg` | 24 / 32 | 600 | Reader h1 |
| `--text-display` | 40 / 44, −0.02em | 600 | Landing H1 only (32/36 at 390px) |

### Spacing

Spacing uses a 4px base. The tokens `--space-1` to `--space-8` are 4, 8, 12, 16, 24, 32, 48 and
64px.

| Use | Value |
| --- | --- |
| Inside components | 8 or 12 |
| Between related groups | 16 |
| Between sections | 32 |
| Page padding | 24 (16 at 390px) |

| Fixed size | Value |
| --- | --- |
| Sidebar | 224 |
| List column | 360 |
| Top bar | 48 |
| Row height | 36 (44 on `pointer: coarse`) |
| Share dialog | 480 |
| Connect dialog | 520 |
| ⌘K overlay | 640 |

### Color

The palette is near-monochrome with one accent. Values map onto the existing variables:

| Variable | Light | Dark | Role |
| --- | --- | --- | --- |
| `--background` | `#FAFAFA` | `#0F0F11` | Canvas |
| `--card` | `#FFFFFF` | `#17171A` | Lists, reader, dialogs, ⌘K |
| `--wash` | `#F2F2F3` | `#222226` | Hover, selected row, subtle fill |
| `--border` | `#E5E5E7` | `#2A2A2F` | Dividers, card edges |
| `--border-strong` (new) | `#909098` | `#68686F` | Input and control edges |
| `--foreground` | `#17171A` | `#EDEDEF` | Text |
| `--muted` | `#63636B` | `#A0A0A8` | Secondary text |
| `--accent` | `#3A5CCC` | `#8EA6FF` | **The accent** |
| `--primary-foreground` | `#FFFFFF` | `#0B1024` | Text on the accent |
| `--danger` (new) | `#C2372B` | `#FF7A6E` | Destructive, Blocked, Refused. Replaces the hard-coded `--color-destructive: #b43d3d`. |
| `--danger-bg` (new) | `#FDF0EF` | `#2A1514` | Destructive confirmation background |
| `--warning` | `#965000` | `#F2B35B` | Stale data, quota |
| `--warning-bg` | `#FFF6E5` | `#2A2010` | |
| `--diff-add` (new) | `#E9F6EC` | `#13261A` | Diff tint only, always with a `+` gutter |
| `--diff-del` (new) | `#FCEBEA` | `#2D1517` | Diff tint only, always with a `−` gutter |

**Measured WCAG 2.x contrast** (script during this design):

| Pair | Light | Dark |
| --- | --- | --- |
| Foreground on background | 17.1 | 16.4 |
| Muted on background, card, wash and diff tints | ≥ 5.2 | ≥ 6.1 |
| Accent on card | 5.9 | 7.7 |
| Accent on wash | 5.2 | 6.8 |
| Text on accent | 5.9 | 8.1 |
| Danger on card | 5.4 | 7.0 |
| Danger on danger-bg | 4.9 | 6.8 |
| Warning on warning-bg | 5.7 | 8.7 |
| Strong border on card | 3.2 | 3.2 (meets WCAG 1.4.11's 3:1 for controls) |

**Accent rules:**
- The accent appears only on the one primary button, links, focus rings, an "on" switch or
  checkbox, the active nav item, and `::selection`.
- It is never used for large fills or decoration.
- A state is always shown with text plus an icon, never with color alone.

**Tailwind mapping:** `@theme`'s `--color-primary` and `--color-ring` already point to `--accent`.
Point `--color-destructive` at `var(--danger)`.

**Theme:** The default follows the system. The existing toggle stays.

### Radii

| Token | Was | Now | Use |
| --- | --- | --- | --- |
| `--radius-sm` | 5 | 4 | Badges, `kbd`, checkboxes |
| `--radius-md` | 7 | 6 | Buttons, inputs, row selection |
| `--radius-lg` | 10 | 8 | Cards, menus, popovers |
| `--radius-xl` | 14 | 12 | Dialogs, sheets, ⌘K |

Pills and avatars use 999.

### Motion

| Token | Enter | Exit | Use |
| --- | --- | --- | --- |
| `--dur-1` | 100ms | 100ms | Hover and press color, switch thumb |
| `--dur-2` | 160ms | 110ms | Menus, popovers, tooltips, toasts, ⌘K |
| `--dur-3` | 220ms | 150ms | Dialogs, sheets, mobile panel push |

- **Easing:** enter `cubic-bezier(0.16,1,0.3,1)`, exit `cubic-bezier(0.4,0,1,1)`, movement
  `cubic-bezier(0.2,0,0,1)`.
- **What may animate:** opacity and transform only. Never size or position properties.
- **No decorative motion:** nothing animates on page load, lists never animate reordering, and
  skeletons never shimmer. A skeleton is a static wash block exactly the size of its final
  content.
- **Spinners:** only after 300ms of waiting.
- **State first:** the kill switch updates the row's state immediately. It does not wait for
  the animation.
- **`prefers-reduced-motion: reduce`:** turns off every transform and smooth scrolling. Opacity
  fades of 100ms or less remain.

### Focus

- **Ring:** `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }`. It
  replaces today's 3px/3px.
- **Rows inside scroll containers:** use `outline-offset: -2px`, so the ring is not clipped.
- **Outline removal:** never remove an outline without a replacement.
- **Order and traps:** focus order follows visual order. Dialogs trap focus and restore it on
  close (Radix). ⌘K returns focus to whatever opened it. After a destructive action, focus
  moves to the next row.
- **Target sizes:** at least 24×24px (WCAG 2.5.8), and 44×44px on coarse pointers.

### Icons

lucide (existing): 16px in rows and buttons, 20px in the nav, stroke 1.75, `currentColor`.

## 7. Hard constraints

| Constraint | Rule | How it is checked |
| --- | --- | --- |
| One primary action per screen | At most one visible `[data-primary]` per route and mode | A Playwright assertion on every surface at 1280 and 390, light and dark |
| Zero layout shift | CLS = 0.00. Reserved boxes for skeletons and warnings. Every image has `width`/`height`. `scrollbar-gutter: stable`. Toasts are fixed overlays. No web fonts. No banner pushes content down. | A `PerformanceObserver('layout-shift')` sum of 0 in Playwright for each surface, and Lighthouse |
| Lighthouse ≥ 95 for performance, accessibility and best practices | Landing, plus signed-in Files with fixture data, at the mobile and desktop presets | `npx lighthouse` against a local build. It is not a repo dependency. Record the scores in PROGRESS. |
| Responsive at 1280 and 390 | No horizontal scroll at 390 (`scrollWidth ≤ 390`). Coarse-pointer targets ≥ 44px. | The existing screenshot gallery, extended to every surface and state |
| Bundle | App shell ≤ 120 KB gzipped JS. Markdown, pdf.js and the diff view are lazy chunks. | The Vite build report |

## 8. Subtract first

1. **Keys (secrets proxy and key-request queue) move behind Settings > Keys (advanced), off by
   default.** The backend and tests stay.
   - **Storage:** migration 0005 adds `settings.keys_enabled`. It turns on during migration only
     when the locker already stores a key.
   - **When off:** the services (`submitProxy`, `listSecrets`, `gateSecretList`, `saveSecret`)
     return 404 `feature_disabled`, and MCP `tools/list` omits `locker_secrets_list` and
     `locker_proxy_request`. The check lives in the service, not the transport.
   - **Turning it on or off** is a settings change. It bumps `config_version` and invalidates
     pending proxy actions.
   - **Tests:** test fixtures turn Keys on.
   - The `/secrets` nav item goes away. The route stays.
2. **Default write policy:** agents write and delete freely inside what is shared.
   - Every write is a new revision, and a delete is a restorable tombstone.
   - Approval is opt-in per folder with "Ask before delete or overwrite".
   - The mandatory approval list shrinks to `proxy.request` only.
   - Migration 0005 gives **existing** lockers root rules for both operations, so their behavior
     does not change until the owner turns asking off. New lockers start with none.
3. **Byte-level review leaves the main file view.** Hashes, byte counts, media type and revision
   IDs move behind **View raw** (the existing `byte-review` component).
   - Approval review shows the diff first and keeps View raw.
   - Decisions still send the exact digest, so the binding is unchanged.
4. **Policy, Approvals and Audit stop being destinations.**
   - Policy becomes the share sheet switch plus the Settings > Safety list.
   - Approvals becomes the "Needs you" section in Activity.
   - Audit becomes Activity, with the raw fields under Event details.
5. **Page chrome goes:**
   - the "YOUR LOCKER" eyebrows
   - "N pending approvals · Last refreshed …" on every page
   - the footer slogan

   Polling continues. Staleness appears only when the data is stale, in a reserved slot.

Browser tests that assert removed text are moved to the new location of that UI. None are
deleted.

---

## 9. Access model

### 9.1 Terms

- **Principal:** an agent (`agents.id`). The owner is not a principal: owner requests bypass
  rules, locks and approvals, and every owner request is audited. Tokens authenticate an agent.
  They carry no permissions.
- **Resource:** a canonical path (§9.2).
  - A **folder** resource ends with `/` (the root is `/`). It covers itself and everything
    below it.
  - A **file** resource has no trailing `/`. It covers exactly that path.
  - Folders are implicit, so a rule may name a path that holds no file yet.
- **Permissions:** `read`, `write` and `delete`.
  - They are **independent: write does not imply read,** and delete implies neither. This keeps
    0001–0004 semantics. Write-only "drop box" grants exist and must keep working.
  - The share sheet never creates write-only access. Can edit is all three permissions.
- **Rule:** (agent or every agent, resource, effect, bits, expiry). The effect is `allow`
  (read/write/delete bits, optional expiry) or `deny` (all, no bits, never expires).

### 9.2 Canonical paths: reject, never repair

This is the current `path()` in `src/security.ts`, unchanged. Its tests are in
`tests/paths.test.ts`. Validation runs in this order on a string that has been decoded **at most
once**:

0. **Transport.** HTTP query values are percent-decoded exactly once, by `URLSearchParams`.
   JSON and MCP strings are not decoded. A future route with the path in the URL decodes each
   segment once with `decodeURIComponent`, and rejects a segment that decodes to contain `/`.
   Nothing downstream decodes again.
1. A string that starts with `/`. `notes/a.md` is rejected. There is no implicit root.
2. Equal to its NFC form. NFD input is **rejected, not normalized.** The SDK and CLI normalize
   before sending.
3. At most 1,024 UTF-8 bytes in total and 255 bytes per segment.
4. No `\`, `%`, `?` or `#`, and no Unicode `Cc` (NUL, C0, DEL, C1) or `Cs` (lone surrogate).
   Rejecting any `%` that is left after the single decode disables double encoding:
   - `%252e%252e` decodes to `%2e%2e`, which is rejected.
   - An encoded separator (`%2F`) left in a name is rejected.
   - `%00` decodes to NUL, which is rejected.
5. No `//`. An empty segment is rejected, not collapsed.
6. No `.` or `..` segment. These are rejected, never resolved, so `..` can never escape the root.
7. **Kind:** a file is not `/` and has no trailing `/`. A folder is `/` or ends with `/`. The API
   names the kind, and the trailing slash must agree with it.
8. **Case-sensitive and byte-exact.** `/Proj/` and `/proj/` are different resources.

**Matching:** `covers(resource, target)` is `target.startsWith(resource)` when `resource` ends
with `/`, and `resource === target` otherwise. Folder resources always end in `/`, so `/proj/`
never covers `/projects/a.md`, and a file rule `/proj` covers only `/proj`.

**SQL rules:**
- Match with `=` and `substr(path,1,length(resource))=resource`, both evaluated inside SQLite
  (BINARY collation).
- **Never use `LIKE`.** It is case-insensitive for ASCII, and `_` is a legal name character that
  `LIKE` treats as a wildcard, so `/a_b/` would cover `/aXb/`.
- **Never use `GLOB`** (`*` and `[` are legal name characters).
- **Never bind a length computed in JS.** JS counts UTF-16 units and SQLite counts code points,
  so an emoji counts differently.
- **Pagination order** is SQLite BINARY order. Never sort paths in JS to build a cursor.

**Why reject-not-repair stays:**
- One string maps to one resource, so audit, idempotency digests and rules agree byte for byte.
- Live data and the existing tests depend on it.
- Loosening the rules later is safe. Tightening them later would strand stored paths.

**Display:** Agents choose names, so the UI renders every name inside `<bdi>`
(`unicode-bidi: isolate`). It makes bidi controls and zero-width characters visible, because of
spoofing like `invoice\u202Efdp.exe`.

### 9.3 Rules and evaluation

**Effective permission** = (union of matching, unexpired allows for the agent) **minus** (any
matching deny for the agent or for every agent). Deny wins regardless of specificity:
- deny `/a/` beats allow `/a/b/c.md`
- deny `/a/b/c.md` beats allow `/a/`

Allows add up, so a narrower allow never subtracts. Expiry is strict: an allow is live only while
`expires_at > now`.

`decide(agent, token, path, perm)` checks these steps in order. The first failure is the reason:

1. The token exists for this agent, is not revoked, and has not expired. Otherwise
   `credential_revoked`.
2. The agent is `enabled`. Otherwise `agent_disabled`.
3. No lock (a deny with a NULL agent) covers the path. Otherwise `locked`.
4. No deny for this agent covers the path. Otherwise `blocked`.
5. An unexpired allow for this agent, with `perm`=1, covers the path. Then **allow**.
6. Otherwise `no_grant`.

**Constraints enforced by the schema** (§9.11):
- **At most one row per (agent, resource) and one lock per resource.** The share sheet's single
  choice per row maps to exactly one row.
- **Deny rows have all bits 0 and no expiry.** A query that forgets `effect='allow'` therefore
  still cannot grant through a deny, and a kill switch cannot silently expire.
- **Only a deny may target every agent.** An allow for every agent would hand future agents
  access.
- **Rules cannot be inserted for a revoked agent.**

### 9.4 Kill switches

Every switch takes effect on the agent's next D1 read. There is no cache to expire.

| Switch | Mechanism | Scope | Undo |
| --- | --- | --- | --- |
| (a) Turn agent off | `agents.status='disabled'`. Pending and ready actions are invalidated in the same batch. | Every request from that agent returns 403 `agent_disabled`. | Turn on |
| (b) Lock file | One `deny` row with `agent_id` NULL | Every agent, including agents created later. The owner is unaffected. | Unlock. Agent rows are kept, so earlier sharing returns. |
| (c) Block agent on a file or folder | One `deny` row for that agent | That agent at and below the resource | Choose another level |
| Revoke token or agent | Existing behavior | Returns 401. Revoking an agent is permanent. | None |

For (a), `authenticate()` keeps refusing disabled agents. When the refused token is valid and
its agent is merely disabled, it throws 403 `agent_disabled` with the agent's identity, so the
audit event names the agent. Activity can then show "Codex tried … while off".

### 9.5 Operations and the permissions they need

| Operation | Agent needs | Notes |
| --- | --- | --- |
| `files.list(prefix)` | `listable(prefix)` (§9.6). Each entry needs read. | Filtered in SQL before `LIMIT` |
| `file.metadata(p)`, `file.read(p)` | read(p) | Reads check again after the R2 fetch, before bytes are released (today's `readFile`). |
| `search(q)` | read on each hit | Filtered before ranking and `LIMIT`. No totals. |
| `file.write`, create | write(p) | A 409 on conflict reveals that an exact guessed path exists (§9.6). |
| `file.write`, replace | write(p) | Plus approval when a `file.replace` or `file.write` rule covers p |
| `file.delete` | delete(p) | Plus approval when a `file.delete` rule covers p. Soft delete; restorable while in history. |
| move or rename (future) | read+delete on the source, write on the destination, **for every file** | A folder move checks each child (a blocked or locked child fails the whole move). At most 1,000 files, in one D1 batch. Exact-file rules (allows, denies and locks for every agent) **move with the file** in that batch; folder rules stay. Approvals: `file.delete` at the source, plus `file.replace` at the destination if it exists. |
| copy (future) | read(src), write(dst) | |
| restore | Owner only in Phase 0. Later: write(p). | |
| version history (future, for agents) | read on the file's **current** path | Never by a bare revision ID |
| `identity` / `locker_identity` | (authenticated) | Returns visible grants only (§9.6) |
| `action.get`, `action.result` | The original permission, evaluated again now | Existing behavior. `files.list` results are filtered again per file. |

**Ordering:** Access is checked first, approval second. A denial is never turned into an approval
request.

### 9.6 What an agent can see

**Invariant:** An agent never receives a path, name, count, snippet, size or cursor that comes
from a path it cannot read.

- **`listable(prefix)`** is true when no lock and no deny for the agent covers the prefix, and an
  unexpired read allow either covers the prefix or lies under it. Otherwise 403.
  - Results are the live files under the prefix that pass `accessPredicate('read', …)`, filtered
    in SQL before `LIMIT`.
  - The cursor is the last returned path, sealed as it is today. Pages are full after
    filtering, and there are no totals.
- **Folder names** shown to an agent come only from paths it can read. A blocked or locked
  subfolder or file never appears. Neither does a folder with no readable file.
- **Search:** the same predicate in SQL before ranking and `LIMIT`. No total counts. Snippets
  come only from returned rows.
- **`identity`** returns the agent's unexpired allows, except any allow whose resource is itself
  covered by a lock or by a deny for this agent. It never returns denies or locks, and says
  "Some paths inside may be blocked."
- **Errors** never echo a path other than the one the agent sent.
- **Accepted leak:** an agent with write but no read on a path can learn whether an exact path
  it guesses exists (a create conflict returns 409). It learns no names, content or revisions.
  This is the same as S3 `If-None-Match`. The UI never creates write-only access.
- **Not a goal: controlling where data flows.** An agent that can read a file can copy its
  content anywhere it can write. Access is checked per request, not per byte.

### 9.7 Errors and audit

| Situation | HTTP | Code the agent sees | Audit (owner only) |
| --- | --- | --- | --- |
| Token unknown, expired or revoked | 401 | `unauthorized` | Anonymous deny (existing) |
| Agent is off | 403 | `agent_disabled` | `reason_code=agent_disabled`, attributed |
| Path is invalid | 400 | `invalid_path` | Existing |
| Not permitted (no grant, blocked or locked) | 403 | `access_denied` | `reason_code=access_denied`, `metadata.denied_by` = `no_grant`, `blocked` or `locked` |
| Permitted, but the file is missing | 404 | `not_found` | Existing |

The decision is computed **before** any lookup in `files`, so 403 versus 404 reveals nothing
about existence. One agent-visible code covers all three causes of a denial. The message is:
"This path is not shared with this agent. Ask the owner to share it."

**Audit writing:**
- The existing transport catch-alls (`src/index.ts` and `callTool` in `src/mcp-tools.ts`) already
  write exactly one `deny` event per failed request.
- `authorize()` throws a `LockerError` that carries `denied_by`. The catch-all records it after
  `denied_by`, `agent_id` and `level` are added to `metadataFields` in `src/audit.ts`.
- If the audit write fails, the response becomes 503 `audit_unavailable` (existing). No bytes
  are released and no side effect happens.
- Items filtered out of a list or search produce no events.

**Compatibility:**
- About 25 test assertions on `not_found_or_not_allowed` for permission failures change to
  403 `access_denied`.
- The SDK and CLI accept both codes during the transition.
- Keys keep `not_found_or_not_allowed`.

### 9.8 One entry point, zero caching

**`src/access.ts` is the only module that reads or writes `access_rules`.** A grep test fails the
build if any of these is found:
- `access_rules` anywhere else in `src/`
- `folder_grants` anywhere outside `migrations/`
- `LIKE` or `GLOB` in `access.ts`

The module exports (types in §9.9):
- **`decide(c, path)`**: one D1 round trip returning all bits and reasons (the SQL is below).
  `verdict(access, perm)` turns that into a decision.
- **`authorize(c, perm, path)`**: throws 403 or does nothing. Owner requests return immediately.
  **Every** file service calls it before any work.
- **`authorizeList(c, prefix)`**: the `listable` check.
- **`accessPredicate(perm, agentExpr, pathExpr)`**: a SQL fragment for set queries (list,
  search) and for **commit guards**. Its arguments are `SqlExpr` values: a closed union of
  column names, never user input. `perm` is checked against a closed set.
- **`visibleGrants(c)`**, plus the owner functions `share`, `shareState`, `agentRules`, and the
  `replaceGrants` shim.

Transports (HTTP routes, MCP tools, and through HTTP the SDK and CLI) reach files only through
the services in `files.ts`, `file-actions.ts`, `file-read-actions.ts`, `action-records.ts` and
`approvals.ts`. Those services call `access.ts`.

**Checks per operation:**
1. **Before work:** `authorize`.
2. **Reads:** `authorize` again after the R2 fetch, before release.
3. **Writes and deletes:** `accessPredicate(perm, 'a.agent_id', 'a.target')` **inside the D1
   commit batch.** It replaces the `folder_grants` `EXISTS` in `executeFileAction`. A revocation
   between check and commit therefore fails the commit.

**Zero caching:** All of these are banned:
- module-level state
- remembering a result between the check points above
- KV, Durable Objects or the Cache API
- D1 read replicas (the Sessions API) for access reads. If read replication is ever turned on,
  access reads must use a primary-first session.

Each check is a fresh D1 read, so a rule change is visible to the next statement after its
batch commits. The next request after a rule change returns 403 and writes the deny event.
Every rule change also bumps `settings.config_version` and invalidates pending and ready actions
in the same batch (existing).

**Cost:** A point check is one query: one CTE, six `EXISTS` subqueries and one scalar subquery,
using the `access_rules_lookup` index. The API caps each agent at 1,000 rules and the locker at 5,000
locks.

```sql
-- decide(): bind (agent_id, token_id, path). NOW = CAST(unixepoch('subsec')*1000 AS INTEGER)
-- covers(R, P) = (R=P OR (substr(R,-1)='/' AND substr(P,1,length(R))=R))
WITH q(agent, token, path) AS (SELECT ?, ?, ?)
SELECT
 EXISTS(SELECT 1 FROM agent_tokens t WHERE t.id=q.token AND t.agent_id=q.agent
   AND t.revoked_at IS NULL AND t.expires_at>NOW)                                   AS token_ok,
 COALESCE((SELECT status='enabled' FROM agents WHERE id=q.agent), 0)                AS agent_on,
 EXISTS(SELECT 1 FROM access_rules r WHERE r.agent_id IS NULL AND r.effect='deny'
   AND covers(r.resource, q.path))                                                  AS locked,
 EXISTS(SELECT 1 FROM access_rules r WHERE r.agent_id=q.agent AND r.effect='deny'
   AND covers(r.resource, q.path))                                                  AS blocked,
 EXISTS(SELECT 1 FROM access_rules r WHERE r.agent_id=q.agent AND r.effect='allow' AND r.read=1
   AND (r.expires_at IS NULL OR r.expires_at>NOW) AND covers(r.resource, q.path))   AS can_read
 -- , can_write and , can_delete: the same subquery with r.write=1 / r."delete"=1
FROM q;

-- accessPredicate(perm, A, P), used in list, search and commit guards:
(EXISTS(SELECT 1 FROM access_rules r WHERE r.agent_id=A AND r.effect='allow' AND r."<perm>"=1
   AND (r.expires_at IS NULL OR r.expires_at>NOW) AND covers(r.resource, P))
 AND NOT EXISTS(SELECT 1 FROM access_rules d WHERE (d.agent_id=A OR d.agent_id IS NULL)
   AND d.effect='deny' AND covers(d.resource, P)))
```

### 9.9 TypeScript sketch

```ts
// src/access.ts
export type Permission = 'read' | 'write' | 'delete';
export type Bits = Record<Permission, boolean>;
export type FolderPath = '/' | `/${string}/`;
export type FilePath = `/${string}`;                    // validated: no trailing '/'
export type Resource = FolderPath | FilePath;
export type DeniedBy = 'credential_revoked' | 'agent_disabled' | 'locked' | 'blocked' | 'no_grant';
export type SqlExpr = 'q.agent' | 'q.path' | 'a.agent_id' | 'a.target' | 'f.path'; // never user input

export interface AccessRule {
  id: string;
  agentId: string | null;          // null = every agent; only with effect 'deny' (a lock)
  resource: Resource;
  effect: 'allow' | 'deny';
  read: boolean; write: boolean; delete: boolean;  // all false when effect is 'deny'
  expiresAt: number | null;        // always null when effect is 'deny'
  source: 'owner' | 'migrated';
  version: number; createdAt: number;
}
export interface Access { tokenOk: boolean; agentOn: boolean; locked: boolean; blocked: boolean; allow: Bits }
export type Decision = { ok: true } | { ok: false; deniedBy: DeniedBy };

export function verdict(a: Access, perm: Permission): Decision;          // order of §9.3
export function decide(c: Context, path: Resource): Promise<Access>;     // one D1 read
export function authorize(c: Context, perm: Permission, path: Resource): Promise<void>; // 403 + denied_by
export function authorizeList(c: Context, prefix: FolderPath): Promise<void>;
export function accessPredicate(perm: Permission, agent: SqlExpr, path: SqlExpr): string;
export function visibleGrants(c: Context): Promise<Array<{resource: Resource} & Bits & {expiresAt: number | null}>>;

// Owner share API (§4)
export type ShareLevel = 'none' | 'read' | 'edit' | 'blocked';
export interface ShareChange { agentId: string; level: ShareLevel; expiresAt?: number | null } // expiry: read/edit only
export interface ShareRequest {
  expectedVersion: number;          // settings.config_version
  resource: Resource;
  changes?: ShareChange[];          // at most 100
  locked?: boolean;                 // file resources only
  askBeforeDestructive?: boolean;   // folder resources only
}
export interface ShareRow {
  agentId: string; name: string; status: 'enabled' | 'disabled';
  level: ShareLevel | 'custom'; bits: Bits; expiresAt: number | null;   // explicit row at this resource
  effective: Bits;                                                      // verdict for this resource now
  via: Array<{resource: Resource; effect: 'allow' | 'deny'; lock?: true}>; // rules that decided it
}
export interface ShareState {
  version: number; resource: Resource; kind: 'file' | 'folder'; locked: boolean;
  askBefore: {on: boolean; inheritedFrom: FolderPath | null};
  agents: ShareRow[];
}
```

### 9.10 Reference evaluator and property tests

This is the specification in code. It is pure, has no SQL, and is small enough to check by
reading. Production must agree with it on every input.

```ts
const covers = (resource: string, target: string) =>
  resource.endsWith('/') ? target.startsWith(resource) : resource === target;

export function referenceDecide(w: World, agentId: string, tokenId: string, target: string, perm: Permission): 'allow' | DeniedBy {
  const t = w.tokens.find(t => t.id === tokenId && t.agentId === agentId);
  if (!t || t.revoked || t.expiresAt <= w.now) return 'credential_revoked';
  if (w.agents.find(a => a.id === agentId)?.status !== 'enabled') return 'agent_disabled';
  const hit = w.rules.filter(r => covers(r.resource, target));
  if (hit.some(r => r.effect === 'deny' && r.agentId === null)) return 'locked';
  if (hit.some(r => r.effect === 'deny' && r.agentId === agentId)) return 'blocked';
  return hit.some(r => r.effect === 'allow' && r.agentId === agentId && r[perm] &&
    (r.expiresAt === null || r.expiresAt > w.now)) ? 'allow' : 'no_grant';
}
```

**`tests/access-property.test.ts`** runs on Miniflare D1 with the real migrations. It uses a
seeded `mulberry32` PRNG, so no new dependency is needed. `ACCESS_SEED` reproduces a run, and a
failure prints its seed.
- **Each world** has 3 agents (some disabled), tokens (some revoked or expired), up to 14 rules
  (allows with ±1h expiry, denies and locks) and 12 files.
- **The path alphabet is deliberately tricky:** `a`, `a_b`, `aXb`, `A`, `proj`, `projects`,
  `café` (NFC), `🙂`, `x.md` and `b`.
- **Every (agent, target, perm):** `verdict(decide())` equals `referenceDecide`.
- **Every (agent, folder prefix):** the SQL list filter equals the reference filter.
- **The commit guard:** `accessPredicate` on `actions` rows equals the reference.
- **Runtime budget:** Keep the 200 worlds under 20 s locally with `db.batch`. This test and
  the 8,370-decision migration test each have a 120 s timeout for slower CI runners.

**`tests/access-migration.test.ts`:** Load random `folder_grants` on schema 4, apply 0005, and
require that the new decision equals the legacy union-of-folder-grants decision for every corpus
triple. It also checks the approval rows, `keys_enabled`, and that the old table name fails.

**Verified during this design:** A throwaway prototype ran this exact SQL and evaluator on
Miniflare D1 after the real 0001–0004 migrations.
- **Migration:** 8,370 legacy-versus-new checks with 0 mismatches.
- **Evaluator and list filter:** 53,832 SQL-versus-reference checks with 0 mismatches. These
  covered every denial reason.
- **Schema:** 10 constraint violations were all rejected.
- **The harness can fail:** a mutant that drops the segment-boundary test (`substr(R,-1)='/'`)
  produced 613 mismatches.
- **A second seed** also passed.

### 9.11 Migration 0005 (proposed SQL)

The implementer creates `migrations/0005_access_rules.sql` with exactly this SQL. In the same
change, `checkSchema` expects version 5. Old code running during a deploy window cannot find
`folder_grants`, so it fails closed with 503s until the new code is uploaded. `npm run deploy`
applies migrations before uploading.

```sql
-- 0005: Drive for Agents access model. See DESIGN.md, "Access model".
-- One rule table replaces folder_grants. Effective access for an agent on a path is
-- (union of matching unexpired allows) minus (any matching deny). Deny always wins.
CREATE TABLE access_rules (
 id TEXT PRIMARY KEY,
 agent_id TEXT REFERENCES agents(id),            -- NULL = every agent (deny only: file lock)
 resource TEXT NOT NULL CHECK(substr(resource,1,1)='/' AND instr(resource,'//')=0),
 effect TEXT NOT NULL CHECK(effect IN('allow','deny')),
 read INTEGER NOT NULL DEFAULT 0 CHECK(read IN(0,1)),
 write INTEGER NOT NULL DEFAULT 0 CHECK(write IN(0,1)),
 "delete" INTEGER NOT NULL DEFAULT 0 CHECK("delete" IN(0,1)),
 expires_at INTEGER,
 source TEXT NOT NULL DEFAULT 'owner' CHECK(source IN('owner','migrated')),
 version INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 -- A deny carries no permission bits, so a query that forgets effect='allow'
 -- still cannot grant through a deny. Kill switches never expire.
 CHECK((effect='allow' AND read+write+"delete">=1) OR
       (effect='deny' AND read=0 AND write=0 AND "delete"=0 AND expires_at IS NULL)),
 CHECK(agent_id IS NOT NULL OR effect='deny')
);
CREATE UNIQUE INDEX access_rules_agent_resource ON access_rules(agent_id,resource) WHERE agent_id IS NOT NULL;
CREATE UNIQUE INDEX access_rules_lock ON access_rules(resource) WHERE agent_id IS NULL;
CREATE INDEX access_rules_lookup ON access_rules(agent_id,effect);
CREATE TRIGGER access_rules_revoked_agent BEFORE INSERT ON access_rules
 WHEN NEW.agent_id IS NOT NULL AND (SELECT status FROM agents WHERE id=NEW.agent_id)='revoked'
 BEGIN SELECT RAISE(ABORT,'agent_revoked'); END;

-- Same rows, same bits, same expiry: effective access is unchanged (no denies exist yet).
INSERT INTO access_rules(id,agent_id,resource,effect,read,write,"delete",expires_at,source,version,created_at)
 SELECT id,agent_id,prefix,'allow',read,write,"delete",expires_at,'migrated',version,created_at
 FROM folder_grants WHERE read+write+"delete">=1;
-- Code that still reads the old name now fails closed. Drop the archive after one release.
ALTER TABLE folder_grants RENAME TO folder_grants_0004;

-- Approvals become opt-in per folder. Widen the operation list (CHECK needs a rebuild).
CREATE TABLE approval_rules_0005 (
 id TEXT PRIMARY KEY,
 operation TEXT NOT NULL CHECK(operation IN('file.read','file.write','file.replace','file.delete','files.list','secrets.list')),
 prefix TEXT, secret_id TEXT REFERENCES secrets(id), version INTEGER NOT NULL, created_at INTEGER NOT NULL
);
INSERT INTO approval_rules_0005(id,operation,prefix,secret_id,version,created_at)
 SELECT id,operation,prefix,secret_id,version,created_at FROM approval_rules;
DROP TABLE approval_rules;
ALTER TABLE approval_rules_0005 RENAME TO approval_rules;
-- An existing locker keeps today's behavior: ask before every agent delete and overwrite.
-- A fresh database has no settings row yet, so new lockers start with none.
INSERT INTO approval_rules(id,operation,prefix,secret_id,version,created_at)
 SELECT lower(hex(randomblob(16))),o.op,'/',NULL,s.config_version,CAST(unixepoch('subsec')*1000 AS INTEGER)
 FROM settings s, (SELECT 'file.delete' AS op UNION ALL SELECT 'file.replace') o
 WHERE s.id=1 AND s.setup_complete=1;

-- Keys (secrets proxy) are off unless this locker already stores a key.
ALTER TABLE settings ADD COLUMN keys_enabled INTEGER NOT NULL DEFAULT 0 CHECK(keys_enabled IN(0,1));
UPDATE settings SET keys_enabled=1 WHERE id=1 AND EXISTS(SELECT 1 FROM secrets);

UPDATE schema_version SET version=5;
```

### 9.12 Why 0005 does not change effective access

The legacy decision is: the token and agent are active, **and** some unexpired `folder_grants`
row for the agent has the permission bit with `target.startsWith(prefix)`.

After 0005, the same rows exist as `allow` rules with identical bits and expiry. Rows with no
bits granted nothing and are dropped. No `deny` rows exist. The folder branch of `covers` is the
same prefix test. So every (agent, path, permission) decision is identical. The randomized
check in §9.10 confirmed this.

Approval behavior on an existing locker is also identical. The new root `file.delete` and
`file.replace` rules reproduce the old mandatory gates, and `proxy.request` stays mandatory in
code.

### 9.13 Approvals in the new model

- **Code changes:**
  - `owner-config.ts`: `mandatory` becomes `['proxy.request']`, and `operations` gains
    `file.replace` and `file.delete`.
  - `file-actions.ts` `submit`: gating becomes `requiresReview(c, op, path)` only. A replacement
    (`expected_revision != null`) checks `file.replace` and `file.write`. A create checks
    `file.write`. A delete checks `file.delete`.
- **Rules add up.** A rule on `/proj/` applies to everything below it, and no deny exists for
  approvals.
- **Execution after approval** evaluates `accessPredicate` again inside the commit batch. A
  block, lock or turned-off agent after approval fails the execution, even if invalidation has
  not run yet.

### 9.14 Edge cases the tests must cover

**Paths and matching**
1. `/proj/` does not cover `/projects/a.md`. A file rule `/proj` covers only `/proj`, not
   `/proj/a.md` and not `/projects`.
2. `/a_b/` does not cover `/aXb/c`, which proves there is no `LIKE`. `/A/` does not cover
   `/a/x`.
3. Emoji and other astral characters in segments: SQL and JS agree on prefix matching and on
   pagination order.
4. These are all rejected, with no side effect and no audit target outside the input:
   - NFD (`/cafe\u0301`) and U+037E (whose NFC is `;`)
   - `//`, `.`, `..` and a missing leading slash
   - `%2F` after one decode, `%252e%252e`, NUL, and controls
5. Inputs at the 1,024-byte and 255-byte limits are accepted. One byte more is rejected.
6. A file rule `/a` and a folder rule `/a/` are distinct. A file `/a` and files under `/a/` can
   both exist, and each is decided independently.
7. The root: allow `/` covers everything, and a deny or lock on `/` blocks everything.

**Rule algebra**

8. Deny beats a more specific allow, an equal allow and a broader allow. A lock beats all of
   them.
9. Allows add up: read on `/a/` plus write on `/a/b/` gives both permissions on `/a/b/x`.
10. Write without read: create works, but read, list and metadata return 403. A create conflict
    returns 409, as documented.
11. Expiry: one millisecond before, the allow is live. At equality and after, it is expired.
    The schema rejects a deny with an expiry.
12. A lock applies to an agent created after the lock, and never to the owner.
13. Rules on paths that do not exist yet take effect when the file appears.
14. The schema rejects: a deny with bits, an allow without bits, an allow for every agent, a
    duplicate (agent, resource), a duplicate lock, a rule for a revoked or unknown agent, and a
    relative or `//` resource.

**Revocation timing**

15. Removing a rule, blocking, locking or turning the agent off means the very next request
    returns 403, with exactly one deny audit event attributed to the agent.
16. Revocation during an R2 read: the second check blocks release. No bytes are released, and
    the audit shows intent, then deny.
17. Revocation between submit and commit: the commit guard fails, and the action becomes failed
    or invalidated. A replayed idempotency key returns the same terminal state.
18. Revocation while an action waits for approval: the config bump invalidates it. If
    invalidation is skipped, the commit guard still refuses.
19. Turning an agent off during an MCP `wait_seconds` poll: the next poll iteration returns 403.
20. A failed audit write on a denial returns 503 `audit_unavailable`. Nothing is released.

**Visibility**

21. `list('/')` with a denied `/proj/secret/` and a locked `/proj/a.md`: neither name, nor any
    folder derived only from them, appears. Pages are full after filtering. A cursor never
    resumes into hidden entries.
22. `listable`: an allow only at `/p/q/x.md` makes `list('/')` return only that file. A prefix
    with no readable intersection returns 403.
23. Search: no hits, snippets or counts from unreadable files. A query that matches only a
    locked file looks the same as no match.
24. `identity` omits allows whose resource is locked or denied, and never shows denies.
25. 403 versus 404: an unpermitted missing path and an unpermitted existing path return the
    same 403. A permitted missing path returns 404.
26. Action status and results are filtered again under current rules.

**Moves (when added)**

27. A move needs read+delete on the source. Write without read on the source cannot move it
    into a readable place.
28. A folder move with one blocked or locked child fails as a whole and changes nothing.
29. Exact-file rules (including locks and denies for other agents) follow the file. A block on
    `/a.md` for agent B still applies at `/b.md`.

**Migration and wiring**

30. 0004 to 0005 gives identical decisions on random grants. Zero-bit grants are dropped.
    Expiry is kept. The `folder_grants` name no longer exists. Existing lockers get the root
    approval rows, and fresh databases get none.
31. HTTP, MCP and SDK/CLI give the same decision for the same agent, path and permission
    (conformance over all transports).
32. The grep test: `access_rules` appears only in `src/access.ts`. `folder_grants` appears only in
    migrations. `access.ts` contains no `LIKE` or `GLOB`.
33. Owner requests ignore rules and locks. Agent tokens on owner routes still fail.
34. Performance: with 1,000 rules for one agent, a point check stays under 20 ms in local
    Miniflare, and list returns a full page of 100.

### 9.15 Call sites that move to `src/access.ts`

Today, 14 call sites across 8 files decide file access or touch `folder_grants` directly. All of
them change in the evaluator chunk:

| File | Lines | What it does now |
| --- | --- | --- |
| `src/auth.ts` | 20–24 | `grants()` for identity |
| `src/auth.ts` | 31–39 | `folderAllowed` and `requireFolder` (becomes `authorize`) |
| `src/files.ts` | 18, 36, 41 | read and metadata checks before and after R2 |
| `src/files.ts` | 68 | List prefilter (becomes `accessPredicate`) |
| `src/file-read-actions.ts` | 14–15 | `gateFileRead` |
| `src/file-actions.ts` | 36–39 | `fileAction` |
| `src/file-actions.ts` | 54, 62 | `submitWrite` and `submitDelete` |
| `src/file-actions.ts` | 158 | Execution check |
| `src/file-actions.ts` | 173 | **Commit guard** |
| `src/action-records.ts` | 27–28, 35–37, 82–83 | Action access and result filters |
| `src/approvals.ts` | 119 | Review scope |
| `src/approvals.ts` | 232 | `files.list` result filtered again |
| `src/agents.ts` | 111–113 | `replaceGrants` writes (becomes the shim) |
| `src/owner.ts` | 59 | `agentGrants` reads |

Also: `auth.ts` `checkSchema` (4 → 5), `owner-config.ts` `mandatory`/`operations`, the
`file-actions.ts` `gated` expression, and `audit.ts` `metadataFields`.

## 10. Open decisions for the owner

1. **Token lifetime.** The schema caps tokens at 30 days (a CHECK in 0001), so every connected
   agent breaks monthly unless renewed. "Connect once" needs longer-lived or renewable tokens.
   That requires a token-table rebuild migration, and foreign keys make it non-trivial.
   Phase 0 shows the expiry on each agent row and offers Renew.
2. **Reader dependencies.** Rendering Markdown and PDF well needs two new runtime dependencies,
   both lazy-loaded: a Markdown renderer with HTML disabled (for example `markdown-it`) and
   `pdfjs-dist`. Nothing in the current dependencies does this.
3. **History default.** Raise the default retention for new lockers from 7 to 30 days, so "every
   change is kept" holds for a month.
4. **Name.** "Drive for Agents" is a working name. The landing copy avoids depending on it.
