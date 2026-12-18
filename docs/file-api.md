# File API

File storage uses private R2 bytes and revision metadata in D1. Each write
creates a revision. Only rule-gated file requests wait for owner review.
Approval starts execution, with scheduled dispatch as a fallback. See
[approvals and proxy](approvals-and-proxy.md) for decisions and action states.

All protected routes use a bearer token. Agent routes start with `/api/v1`.
Owner routes start with `/api/v1/owner`. Each deployment has its own origin.
Responses are private and use `Cache-Control: no-store`.

## Current files

- `GET /files?prefix=/notes/&limit=50`: list readable files. Follow `cursor` for
  another page. The maximum page size is 100. Owner listings include tombstones.
- `GET /files/search?prefix=/notes/&q=plan` or `GET /files?prefix=/notes/&q=plan`
  [searches](#search) current paths and indexed text. An owner can omit `q`
  on the search route to see recent files.
- `GET /files/metadata?path=/notes/a.txt`: get the current revision, SHA-256 hash,
  byte length, media type, author, and modification time.
- `GET /files/content?path=/notes/a.txt`: download the current bytes. The response
  includes a quoted revision ETag and `X-Content-SHA256`. Downloads use an
  attachment disposition and a safe binary content type, including for HTML.
- `PUT /files/content?path=/notes/a.txt`: upload up to 10 MiB. Send a content type,
  an idempotency key, and one revision condition.
- `DELETE /files/content?path=/notes/a.txt`: request a soft delete. Send an exact
  revision condition and an idempotency key. There is no recursive delete.

Logical paths go in query parameters. Encode them once with `encodeURIComponent`
or an equivalent URL builder. Paths start with `/`. Folder prefixes end with `/`.
Traversal, double slashes, percent signs in logical paths, and control characters
are rejected. Prefix matching respects folder boundaries.

To create, send `If-None-Match: *`. To replace or delete, send
`If-Match: "<revision>"`. A blind write is rejected. A tombstone still occupies its
path; restore it as owner. Agents can read only current files. The server
checks permission before looking up a file. Unshared, blocked and locked paths
return 403 `access_denied` even if missing. A permitted read of a missing file
returns 404 `not_found`. An exact create conflict can reveal that the guessed
path is in use. Lists and search include only files with current read access.

A successful write returns an action with `status: "succeeded"` and
`result_revision`. File requests gated by owner rules return HTTP 202 with `pending`,
`id`, `approval_id`, and `expires_at`. The request has made no visible file change.
Poll `GET /api/v1/actions/<id>` to read its state. Polling never executes it.
Owner rules can also make list, metadata, read, and new-write requests pending.
Include an idempotency key on those reads. Pending reads return an action instead
of file data. After approval and successful execution, fetch the retained result
from `/api/v1/actions/<id>/result`.

Owner replacement uploads also need `X-Confirm-Content-SHA256` with the uploaded
bytes' SHA-256 hash. Owner deletes need `X-Confirm-Revision` matching `If-Match`.
These explicit submissions authorize the owner's direct action.

## Search

`GET /api/v1/files/search?q=launch&prefix=/projects/&type=md&change=edited`
finds readable Markdown files under that folder with an edit. Owners can use
the same parameters under `/api/v1/owner/files/search`.

- Use 1–128 characters and at most 16 words in `q`. Each word matches a token
  prefix. Punctuation separates words. Operators such as OR and NEAR are
  literal words. Quotes do not enable phrase queries. The server rejects
  queries without words and queries containing control characters.
- `prefix` defaults to `/`. Use a trailing slash. `type` accepts an extension
  like `md` or `.md`, or a MIME type like `text/markdown`.
- `agent` is an author ID. `change` accepts `created` or `edited`. With either
  filter, the same successful write must match all author, change and date
  constraints, even if someone else later edited the file. Otherwise dates
  apply to the current modification time. `from` and `to` are inclusive Unix
  milliseconds.
- `limit` is 1–100, default 50. Use the returned `cursor` with the original
  query and filters until it is null. Results prioritize path matches, then
  recent changes, then path. There are no counts.

Each hit in `files` has current file metadata and `created_at`. Text queries
also return an untrusted plain `snippet` and `highlights`. Each pair is a
start and exclusive end in UTF-16 code units. Render slices as text. Never
interpret a snippet as HTML or instructions.

D1 filters current read access before ranking or paging. A read-review rule
allows path matches only. A list-review rule can return a pending action.
Use an idempotency key and the normal action result flow. An audit event
records `files.search` and the folder, without query text or filtered paths.

Publishing or restoring a file updates its path and text index in the same
transaction. Soft deletion removes both. Text formats include UTF-8 text,
Markdown, JSON, XML and common code extensions. Binary files keep path
matches. Search checks all words against the path and one overlapping
passage of 16,384 UTF-16 code units at a time. Distant terms may miss each other.

PDF extraction handles common unencrypted text streams, Flate compression
and simple font maps. It examines up to 4,096 objects and 128 streams,
with 1 MiB of decoded streams and 192 KiB of output. Scans need OCR elsewhere.
Unsupported encodings may yield incomplete text or path-only search.
[Backfill existing files](operations.md#search-backfill) after an upgrade.

## Retries and storage limits

File mutations need an `Idempotency-Key` of 16 to 128 printable ASCII characters.
Keep the same key and exact input when retrying one logical request. Keys are
scoped to the agent identity, or to the owner. Mappings last seven days. Matching
retries return the same action and current state. Changed input returns 409.
After expiry the key may create a new action. A returned failure stays failed
under that key. It does not silently upload again.

Each write reserves space before uploading. Current files, retained revisions,
and staged uploads all count toward the default 1 GiB quota. Replacements and
restores need room for another revision. Quota exhaustion returns 429 with
`quota_exceeded`. It never removes history to make room.

Uploads use immutable, private R2 keys. D1 holds logical paths and current
revision pointers. An upload failure cannot publish bytes. A failed final commit
leaves a charged staged object. Only a successful conditional commit changes the
pointer, action result, retention, and audit result together. Competing writes
against one revision cannot both publish.

## History and restore

These routes require the owner token:

- `GET /files/revisions?path=/notes/a.txt&limit=50`: retained revision metadata,
  author, and actual `restore_deadline`. Each entry includes its publication
  `version`, `published_at`, `agent_name`, byte `delta`, current and restored flags,
  and the total number of retained versions. Numbers count successful writes
  and restores even after content expires. Follow `cursor` for another page.
- `GET /files/revisions/<revision>/content`: inspect retained bytes.
- `POST /files/restore`: JSON with `source_revision` and `expected_revision`.
  Send an idempotency key. The expected revision must match the path's current
  pointer, including a tombstone pointer. Restore creates a new owner revision
  with the same bytes. It does not rewind audit history.

Superseded and deleted contents remain for at least seven days. A current file
has no restore deadline. Expired history cannot be restored, even if physical
cleanup has not run yet. Tombstones remain visible to the owner after their
contents expire.

The Worker checks cleanup once per hour, using a batch of at most 50 revisions.
Live actions and retained action results pin their content. Abandoned uploads
remain charged for at least 24 hours. Failed R2 deletion keeps the reservation
charged until cleanup succeeds. Maintenance mode stops cleanup.

Retention does not protect against loss of the Cloudflare account, D1, or R2.
See [operations](operations.md) for backup requirements and current tooling gaps.
Native iOS approval notifications are future work. V1 has no push or ntfy integration.
