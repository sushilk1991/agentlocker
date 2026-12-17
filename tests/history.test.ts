import { afterAll, beforeAll, expect, it } from 'vitest';
import { submitWrite } from '../src/file-actions';
import { readFile, restore, retainedContent, revisions } from '../src/files';
import { unified } from '../web/src/lib/history-diff';
import { bytes } from '../src/security';
import { database } from './helpers';
import { key, setupAgent } from './approval-helpers';

let f: Awaited<ReturnType<typeof database>>;
beforeAll(async () => {f = await database();});
afterAll(async () => {await f?.runtime.dispose();});

it('numbers three agent edits in publication order and appends an audited, conditional owner restore', async () => {
 const {a, c, owner} = await setupAgent(f, false), path = '/mine/plan.md';
 const drafts = ['# Plan\n', '# Plan\nFirst pass.\n', '# Plan\nReady.\n'];
 const ids: string[] = [];
 for (const draft of drafts) {
  const write = await submitWrite(c, path, bytes(draft), 'text/markdown', ids.at(-1) ?? null, key());
  ids.push(write.result_revision!);
 }
 const history = await revisions(owner, path);
 expect(history.revisions).toMatchObject([2, 1, 0].map(i => ({
  revision: ids[i], version: i+1, agent_name: a.name, created_at: expect.any(Number),
  delta: drafts[i].length - (drafts[i-1]?.length ?? 0), current: Number(i === 2), restored: 0,
 })));
 const previous = await retainedContent(owner, ids[1]), latest = await retainedContent(owner, ids[2]);
 const diff = unified(previous.data, latest.data)!;
 expect(diff.map(row => row.kind)).toEqual(['same', 'removed', 'added']);
 expect(diff[1].pieces.map(piece => piece.text).join('')).toBe('First pass.');
 expect(diff[2].pieces[0]).toMatchObject({marked: true, text: 'Ready'});
 await expect(restore(owner, ids[0], ids[1], key())).rejects.toMatchObject({code: 'revision_conflict'});
 const result = await restore(owner, ids[0], ids[2], key());
 expect(ids).not.toContain(result.revision);
 expect((await readFile(owner, path)).data).toEqual(bytes(drafts[0]));
 const page = await revisions(owner, path, 2);
 expect(page.revisions[0]).toMatchObject({version: 4, current: 1, author_kind: 'owner', restored: 1});
 expect([...page.revisions, ...(await revisions(owner, path, 2, page.cursor!)).revisions].map(r => r.revision))
  .toEqual([result.revision, ids[2], ids[1], ids[0]]);
 const event = await f.db.prepare("SELECT metadata FROM audit_events WHERE operation='file.restore' AND result='restored' AND target=?").bind(path).first<string>('metadata');
 expect(JSON.parse(event!)).toMatchObject({revision: result.revision, source_revision: ids[0]});
 await f.db.prepare('UPDATE file_revisions SET retain_until=1 WHERE id=?').bind(ids[0]).run();
 expect((await revisions(owner, path)).revisions.map(r => r.version)).toEqual([4, 3, 2]);
});
