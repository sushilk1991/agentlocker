# Operating a locker

Keep the owner token in a password manager. Keep an offline copy of each
encryption key, its version, and the deployment ID. These are separate from the
database. Keep a record of the Worker name, D1 ID, R2 bucket, canonical origin,
application version, and applied migrations. Treat files and exports as private.

## Credentials

To replace a lost or exposed owner token, generate a new 32-byte random value
as hex on a trusted terminal. Save it, then use Cloudflare's Worker secret editor
or the protected prompt:

```sh
npx wrangler secret put OWNER_TOKEN
```

Existing tabs must sign in with the new value. Do not clear D1 setup state.
Replacing the owner token does not require changing encryption keys or agents.

Agent task tokens appear once. Issue a new one, update the agent's private
credential settings, then revoke the old token. If exposure is suspected, revoke
first. Disable or revoke the whole agent when necessary. Revocation blocks new
access and unclaimed work; it cannot recall a send that has already reached a
service. Remove direct copies of protected provider keys from agent configs.

Rotate a provider key by saving a replacement through the owner secret API.
See [secret setup](approvals-and-proxy.md). Saved values cannot be retrieved,
even by the owner. Changing a secret or its policy invalidates pending work
conservatively. Inspect the audit log and check the destination for unknown sends.

## Storage encryption keys

Storage encryption rotation is different from provider key rotation. Records
carry a key version. The Worker accepts `PREVIOUS_ENCRYPTION_KEY` as a secret and
`PREVIOUS_KEY_VERSION` as non-secret configuration for that exact prior version.
There is no fallback to a random key. AES-GCM also binds records to the
deployment ID and record identity.

The resumable re-encryption tool is not implemented. Do not change
`LOCKER_ENCRYPTION_KEY`, its version, or `DEPLOYMENT_ID` on a populated locker
as a routine update. Do not remove an old key while records still use it.
Losing a required key makes those records unreadable. Generating a replacement
does not recover them. Keep key backups outside the Cloudflare account.
Saved notification details use the same key. Approval links are signed with a key
derived from it, so changing it stops every link already sent.

## Upgrades

This checkout requires migrations 0001–0008 and schema version 8.
Migration 0005 preserves each nonempty folder grant and expiry as an allow.
It renames the old table to `folder_grants_0004`. Configured lockers start
with root review for deletes and overwrites. Keys start on only if a stored
key exists. New lockers start with both features off.

Migration 0006 installs the search index. Plan a maintenance window. A schema
5 Worker cannot serve schema 6.
Migration 0007 adds notification channels and approval links. Both start empty.
It changes no existing rows. A schema 6 Worker cannot serve schema 7.
Migration 0008 adds up the stored bytes once and keeps the total in
`storage_usage`. Triggers update it with every revision, so quota checks and the
web app no longer scan the file history. It also drops an index that duplicated
the unique path. It changes no file rows. A schema 7 Worker cannot serve schema 8.
Do not roll back the Worker alone. Test a backup and matching restore before
upgrading. The archived table is a migration snapshot and will go stale.
No production upgrade or rollback drill is recorded yet.

Before an upgrade, take and verify a consistent backup. Stop protected activity
and scheduled mutation through maintenance mode, and let executing attempts
settle. Unknown sends stay unknown. Apply migrations to the selected deployment,
then deploy compatible code only after migrations succeed:

```sh
npm run deploy
```

The deploy script applies remote migrations before uploading code and preserves
the live deployment ID. Keep its selected bindings and `.agentlocker/` record.
See the [deployment guide](deploy.md) for disposable checks. Migration failures
stop the upgrade. Rerun deployment after addressing the failure; it skips
applied migrations. Do not edit released migrations, delete migration tracking,
or run destructive down-migrations to force an older Worker to start. A code
rollback is valid only when it supports the resulting schema.

## Search backfill

Migration 0006 indexes the paths of live, published files. It queues their
contents because SQL cannot read R2. With the matching Worker running and
maintenance off, make authenticated owner requests to
`POST /api/v1/owner/files/reindex` with no body until `done` is true.
Run one request at a time. Each `done: false` response identifies the
indexed path and revision. Stop on errors. Investigate missing or damaged
objects before retrying. Reuse the same path with `?path=/notes/plan.md`
to repair a specific live file. Encode paths once.

The Worker verifies bytes against the stored length and hash. A concurrent
replacement or deletion prevents a stale index commit. Retrying without a
path picks the next outstanding row. New writes and restores update the index
automatically. A delete removes all indexed passages for that path.

## Backup and restore boundary

Audit exports and seven-day file history are useful, but neither is a complete
backup. A full backup needs D1 metadata, referenced private R2 objects, deployment
settings, and separately saved encryption keys. Token hashes and sensitive
metadata are in D1 even when secret fields are encrypted.

The consistent backup/recovery tooling and a restore drill are still release
work. The following commands are building blocks, not a verified complete
runbook. They were checked against local Wrangler help; no cloud backup was
taken in this chunk. Use your own Cloudflare account authority with permission
to export the selected D1 database and read the selected private R2 bucket.
Agent and owner API tokens do not grant those Cloudflare permissions.

**Schema 6 export limitation.** With a local FTS5 table, Wrangler 4.50.0
refused a full D1 export. Exporting an ordinary table by name worked locally.
The example below saves just one table and one object. Inventory all ordinary
tables, constraints, indexes, triggers and migration tracking before a backup.
Keep the FTS virtual table, its shadow tables and `search_documents` out of
a table-by-table dump. They contain derived, private data. In an isolated
restore, recreate the search schema and path queue from migration 0006, then
backfill from verified R2 objects. Do not replay the entire migration over
an existing schema. Verify search access and completeness before opening it
to agents. A complete remote backup and restore drill is still outstanding.

```sh
umask 077
mkdir -p /private/backup/agentlocker
npx wrangler d1 export DB --remote --table files --output /private/backup/agentlocker/files.sql
npx wrangler r2 object get '<bucket>/<object-key>' --remote \
  --file /private/backup/agentlocker/object.bin
```

Cloudflare documents [D1 import/export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
and [R2 object commands](https://developers.cloudflare.com/r2/reference/wrangler-commands/).
Use authenticated S3-compatible tools when copying a whole private bucket.
Never enable public access to make copying easier. Do not put cloud credentials
in command arguments. A D1 dump plus a later bucket listing is not a consistent
snapshot while writes, dispatch, or cleanup can run.

Before calling a backup usable, the remaining runbook must:

1. Set maintenance so protected requests and scheduled work stop, settle active
   attempts, reconcile abandoned sends, and record an audit boundary.
2. Export D1 and every object referenced by current files, retained revisions,
   staged actions, and retained results at that boundary. Verify lengths and
   content hashes against a manifest.
3. Record release/schema versions, deployment ID, key versions, snapshot time,
   audit high-water ID, object keys/hashes, and resource mapping. Store keys
   separately. Keep a verified archive outside the source account.
4. Restore into isolated resources with access and dispatch closed. Preserve
   the deployment ID, install required keys, and set the new canonical origin.
   Disable restored agents, revoke restored tokens, invalidate pending/ready
   actions, and reconcile abandoned sends to unknown without dispatching them.
5. Preserve historical events, append a recovery event, and verify file bytes,
   owner restore, secret decryption, audit continuity, and no send replay. Issue
   fresh agent tokens and enable agents individually after reviewing grants.

Maintenance controls, backup manifests, and recovery state changes need tested
operator tooling. Do not improvise them by resetting setup or editing action
states in a live database. Data after the backup boundary can be lost. Restoring
D1 cannot undo external effects. Keep the instance closed if verification fails.

## Activity and failures

Keep the owner app open for review, or set up [remote notifications](remote-approvals.md).
A message that fails to send never blocks a request. Check **Settings → Remote
notifications** and Activity for the last failure. The app polls every five seconds
while active, slows to 15 seconds when idle, and pauses in hidden tabs. A stale
warning appears after 30 seconds without a successful refresh. Check the audit
record for agent, action, target, decision, result, timestamp, and request ID.
Export filtered history as JSONL or CSV when needed.

Pending does not mean approved. Approved does not mean succeeded. For an unknown
send, check the external service before doing anything else. Never automatically
resubmit it. Do not remove audit rows to free space; archive and storage management
need their own owner procedure.
