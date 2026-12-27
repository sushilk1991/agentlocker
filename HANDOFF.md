# Handoff: feat/perf-polish (28 Dec 2026)

Agent Locker was slow because each request made many D1 calls, one after another.
Several common requests also scanned the whole locker. This branch fixes both,
halves browser test time and corrects the README. Nothing was pushed or deployed.

## Measured

Local Miniflare, the real request handler, 10,000 files, 30,000 audit rows and a
simulated 20 ms per D1 call. Expect the same shape on Cloudflare, not the same numbers.

| Request | Time | D1 calls | Rows read |
| --- | --- | --- | --- |
| Agent read | 327 → 209 ms | 13 → 8 | 29 → 33 |
| Agent write | 527 → 397 ms | 20 → 13 | 30,077 → 74 |
| List a small folder | 303 → 209 ms | 12 → 8 | 10,127 → 231 |
| Search, rare word | 350 → 207 ms | 13 → 8 | 304 → 308 |
| Search, word in every file | 359 → 245 ms | 13 → 8 | 100,228 → 100,232 |
| Open an approval | 473 → 177 ms | 18 → 7 | 35 → 28 |
| Approve to executed | 780 → 443 ms | 31 → 14 | 121 → 109 |
| Web app poll, every 5 s | 170 → 93 ms | 10 → 3 | 10,217 → 211 |
| Minute sweep, 20 waiting | 1,599 → 89 ms | 63 → 3 | 441 → 266 |
| Backfill one file | 174 → 117 ms | 6 → 4 | 23 → 23 |

With 10,000 revisions, one open tab would have used D1's free 5 million daily row
reads in about 41 minutes.

Test time on the same machine:

| Run | Before | After |
| --- | --- | --- |
| One unit test file | 4.8 s | 0.6 s |
| 173 browser tests, three parallel groups | 346 s | 173 s |

## Checks on the final source

- 676/676 tests in 39 files, run as eight groups in separate copies, not one `npm test`.
- `npm run typecheck`, `npm run build` and `git diff --check` passed.
- `npm run test:mcp`: 5/5 groups. `npm run test:smoke -- --local`: 16/16.
- An independent Codex review found no blocker or high issue.
- The new index-scan test fails on the old code.

## Read these first

- `migrations/0008_storage_usage.sql`: running storage total. Schema is now 8.
- `src/access.ts`, `authorizeWith`: a permission check and the reads that depend
  on it, in one batch. A denial throws before any row is used.
- `src/action-records.ts` and `src/approvals.ts`: load an action once, cheaper waits
  and sweep.
- `src/search-index.ts`: a new file no longer scans the search index.
- `tests/round-trips.test.ts`: call budgets that fail if a round trip comes back.

## Before you deploy

- A schema 7 Worker cannot serve schema 8. Turn on maintenance mode, back up, then
  follow [Upgrades](docs/operations.md#upgrades). The migration was tested on local
  populated databases only.
- `?wait=` now writes two audit entries, not one for every check in between.
- The web app poll no longer adds a second `files.usage` audit entry each time.

## Still open

- A very common search word reads about ten rows for each match. Every match is
  permission-checked before ranking, so hidden files cannot affect the order.
- One unreadable R2 object still blocks the unpathed backfill queue.
- One browser test, "saves the exact Markdown draft", failed once while other tests
  ran beside it. It passed in the final run and in six repeats. The cause is unknown.
- No run on real Cloudflare has been recorded.
- The `simplify-arch` skill was not run. Only the owner can start it.
- The UI did not change, so there are no new screenshots. UI copy was reviewed and
  left alone.
