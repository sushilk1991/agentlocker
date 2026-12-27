import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, expect as ui, type Browser, type Page, type Request } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { database } from './helpers';
import { browserMatrix, expectNoPageOverflow } from './browser-helpers';
import { key, setupAgent } from './approval-helpers';
import { submitWrite, submitDelete } from '../src/file-actions';
import { agentGrants } from '../src/owner';
import { replaceGrants } from '../src/agents';
import { saveSecret } from '../src/secrets';
import { share } from '../src/access';

const origin = 'http://127.0.0.1:' + (Number(process.env.AL_TEST_PORT_BASE ?? 18765) + 1);
// Every page has its own context, so one browser serves the whole file.
let browser: Browser;
beforeAll(async () => {browser = await chromium.launch({headless: true, args: ['--disable-features=MacAppCodeSignClone']});});
afterAll(async () => {await browser?.close();});
describe.each(browserMatrix)('React owner management at $width px in $theme with real Worker, D1, R2', ({width, theme}) => {
 let f: Awaited<ReturnType<typeof database>>, page: Page;
 beforeAll(async () => {f = await database(true, true, undefined, origin); page = await browser.newPage({viewport: {width, height: 900}, colorScheme: theme, reducedMotion: 'reduce'}); page.setDefaultTimeout(5000);});
 beforeEach(async () => {if (page.url().startsWith(origin)) await page.evaluate(() => localStorage.removeItem('locker-theme'));});
 afterAll(async () => {await page?.close(); await f?.runtime.dispose();});
 async function login(route: string) {
  await page.goto(origin + route); await page.getByLabel('Owner token', {exact: true}).fill(f.env.OWNER_TOKEN); await page.getByRole('button', {name: 'Sign in', exact: true}).click();
 }
 async function nav(name: string) {
  if (width === 390) await page.getByRole('button', {name: 'Open navigation'}).click();
  if (name === 'Keys' || name === 'Policy') {
   await page.getByRole('link', {name: 'Settings', exact: true}).click();
   await page.getByRole('link', {name: name === 'Keys' ? 'Keys' : 'Extra approval rules', exact: true}).click();
  } else if (name === 'Approvals') {
   await page.getByRole('link', {name: /^Activity/}).click();
   await page.getByLabel('Activity options').click();
   await page.getByRole('link', {name: 'Approvals', exact: true}).click();
  } else await page.getByRole('link', {name, exact: true}).click();
 }
 async function confirm() {await page.getByRole('alertdialog').getByRole('button', {name: 'Confirm decision', exact: true}).click();}
 async function logout() {
  if (width === 390 && await page.locator('#reader').isVisible()) await page.getByRole('button', {name: 'Back to folder'}).click();
  if (width === 390) await page.getByRole('button', {name: 'Open navigation'}).click();
  await page.getByRole('button', {name: 'Sign out', exact: true}).click(); await ui(page.getByRole('heading', {name: 'Sign in to your locker'})).toBeVisible();
 }
 async function downloaded(button: ReturnType<Page['getByRole']>) {const waiting = page.waitForEvent('download'); await button.click(); const file = await waiting; return {name: file.suggestedFilename(), bytes: await readFile((await file.path())!)};}
 async function openFile(path: string) {
  await page.getByRole('button', {name: 'Open ' + path, exact: true}).click();
  const reader = page.locator('#reader');
  await ui(reader.getByRole('heading', {name: path.split('/').at(-1), exact: true})).toBeVisible();
  return reader;
 }
 async function fileAction(name: string) {
  await page.getByRole('button', {name: 'File actions', exact: true}).click();
  return page.locator('.file-menu').getByRole('button', {name, exact: true});
 }
 async function owner(route: string, method: string, body: unknown) {
  return f.runtime.dispatchFetch(origin + '/api/v1/owner/' + route, {method, headers: {authorization: 'Bearer ' + f.env.OWNER_TOKEN, 'content-type': 'application/json', 'idempotency-key': key()}, body: JSON.stringify(body)});
 }
 it('starts on Home with Keys off and persists the owner’s advanced setting between sessions', async () => {
  // Start without the legacy fixture's opt-in. The real setup creates the settings row.
  await f.db.prepare('DELETE FROM settings').run();
  await login('/');
  await page.getByLabel('I saved my owner token').check();
  await page.getByRole('button', {name: 'Confirm and finish setup'}).click();
  await ui(page).toHaveURL(origin + '/');
  await ui(page.getByRole('heading', {name: 'Protected'})).toBeVisible(); await ui(page.getByText('0 agents connected')).toBeVisible();
  await ui(page.getByRole('heading', {name: 'Keys in the vault'})).toHaveCount(0);
  await nav('Files'); await ui(page.getByText('No files yet')).toBeVisible();
  if (width === 390) await page.getByRole('button', {name: 'Open navigation'}).click();
  await ui(page.getByRole('link', {name: /^(Keys|Approvals)$/})).toHaveCount(0);
  await page.getByRole('link', {name: 'Settings', exact: true}).click();
  const toggle = page.getByRole('switch', {name: 'Keys (advanced)'});
  await ui(toggle).toHaveAttribute('aria-checked', 'false');
  await ui(page.getByRole('link', {name: 'Keys', exact: true})).toHaveCount(0);
  await expectNoPageOverflow(page);
  await logout(); await login('/secrets');
  await page.getByRole('link', {name: 'Turn on in Settings'}).click();
  await toggle.click(); await ui(toggle).toHaveAttribute('aria-checked', 'true');
  await ui(page.getByRole('link', {name: 'Key requests'})).toBeVisible();
  await page.getByRole('link', {name: 'Keys', exact: true}).click();
  await ui(page.getByLabel('Secret name', {exact: true})).toBeVisible();
  await logout(); await login('/settings'); await ui(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click(); await ui(toggle).toHaveAttribute('aria-checked', 'false');
  await ui(page.getByRole('link', {name: 'Key requests'})).toHaveCount(0);
  await toggle.click(); await ui(toggle).toHaveAttribute('aria-checked', 'true'); await logout();
 });
 it('hides revision details and complete byte review until View raw', async () => {
  const path = '/raw.txt', text = 'Preview text only';
  const saved = await submitWrite(f.context(), path, new TextEncoder().encode(text), 'text/plain', null, key());
  await login('/files'); const reader = await openFile(path);
  await ui(reader.locator('.plain-text')).toHaveText(text);
  await ui(reader.locator('.byte-review')).toHaveCount(0);
  await ui(reader).not.toContainText('SHA-256');
  await ui(reader).not.toContainText(saved.result_revision!);
  await ui(reader).not.toContainText('text/plain');
  await reader.getByRole('button', {name: 'View raw'}).click();
  await ui(reader.getByRole('region', {name: 'Raw file'})).toContainText(saved.result_revision!);
  await ui(reader.locator('.byte-review')).toContainText(Buffer.from(text).toString('base64'));
  await reader.getByRole('button', {name: 'Hide raw'}).click();
  await ui(reader.locator('.byte-review')).toHaveCount(0);
  await expectNoPageOverflow(page); await logout();
 });
 it('shares a folder and blocks the agent on its very next file request, with keyboard focus restored', async () => {
  const {a, t} = await setupAgent(f, false), path = '/mine/plan.txt';
  await submitWrite(f.context(), path, new TextEncoder().encode('Draft'), 'text/plain', null, key());
  const read = async () => {
   const response = await f.runtime.dispatchFetch(origin + '/api/v1/files/content?' + new URLSearchParams({path}), {headers: {authorization: 'Bearer ' + t.token}});
   await response.arrayBuffer(); return response.status;
  };
  await login('/files');
  await page.getByRole('button', {name: 'Share /mine/', exact: true}).click();
  const dialog = page.getByRole('dialog'), access = dialog.getByRole('combobox', {name: 'Access for ' + a.name, exact: true});
  await ui(access).toHaveValue('edit');
  const ask = dialog.getByRole('switch', {name: 'Ask before delete or overwrite'});
  await ui(ask).toHaveAttribute('aria-checked', 'false');
  await ask.click(); await ui(ask).toHaveAttribute('aria-checked', 'true');
  await ask.click(); await ui(ask).toHaveAttribute('aria-checked', 'false');
  await dialog.getByRole('button', {name: 'Done'}).click();
  await page.getByRole('button', {name: 'Open /mine/'}).click();
  const reader = await openFile(path), share = reader.getByRole('button', {name: 'Share ' + path});
  expect(await read()).toBe(200);
  await share.focus(); await page.keyboard.press('Enter');
  await ui(dialog).toHaveAccessibleName('Share plan.txt');
  await ui(page.locator('[data-primary]:visible')).toHaveCount(1);
  await ui(access).toHaveValue('none');
  await ui(access.locator('option[value=read]')).toBeDisabled();
  await ui(dialog).toContainText('Inherits Can edit from /mine/');
  await access.selectOption('blocked'); await ui(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await ui(access).toHaveValue('blocked'); expect(await read()).toBe(403);
  await ui(dialog.getByRole('button', {name: 'Done'})).toBeEnabled();
  await access.selectOption('none'); await ui(access).toHaveValue('none'); expect(await read()).toBe(200);
  const lock = dialog.getByRole('switch', {name: 'Lock file'});
  await lock.click(); await ui(lock).toHaveAttribute('aria-checked', 'true'); expect(await read()).toBe(403);
  await ui(access).toBeEnabled(); await expectNoPageOverflow(page);
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.keyboard.press('Escape'); await ui(share).toBeFocused(); await logout();
 });
 it('gives live access when the owner changes the level of an expired share', async () => {
  const {a, t} = await setupAgent(f, false), path = '/lapsed/plan.txt';
  await submitWrite(f.context(), path, new TextEncoder().encode('Draft'), 'text/plain', null, key());
  const expectedVersion = (await f.db.prepare('SELECT config_version FROM settings').first<number>('config_version'))!;
  await share(f.context(), {expectedVersion, resource: path, changes: [{agentId: a.id, level: 'read', expiresAt: Date.now() - 60000}]}, key());
  const read = async () => {
   const response = await f.runtime.dispatchFetch(origin + '/api/v1/files/content?' + new URLSearchParams({path}), {headers: {authorization: 'Bearer ' + t.token}});
   await response.arrayBuffer(); return response.status;
  };
  expect(await read()).toBe(403);
  await login('/files');
  await page.getByRole('button', {name: 'Open /lapsed/'}).click();
  const reader = await openFile(path);
  await reader.getByRole('button', {name: 'Share ' + path}).click();
  const dialog = page.getByRole('dialog'), access = dialog.getByRole('combobox', {name: 'Access for ' + a.name, exact: true});
  await ui(access).toHaveValue('read'); await ui(dialog).toContainText('Expired');
  await access.selectOption('edit'); await ui(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await ui(access).toHaveValue('edit');
  expect(await read()).toBe(200);
  await dialog.getByRole('button', {name: 'Done'}).click(); await logout();
 });
 it('creates, replaces, downloads, deletes, and restores exact bytes while keeping uploaded HTML inert', async () => {
  await login('/files');
  const path = '/browser/report.html', original = Buffer.concat([Buffer.from('<script>window.filePwned=1</script>'), Buffer.from([0, 255, 128])]), replacement = Buffer.from('replacement bytes');
  const writes: Record<string, string>[] = [], deletes: Record<string, string>[] = [], restores: unknown[] = [];
  const observe = (request: Request) => {
   if (request.url().includes('/owner/files/content?')) {if (request.method() === 'PUT') writes.push(request.headers()); if (request.method() === 'DELETE') deletes.push(request.headers());}
   if (request.url().endsWith('/owner/files/restore')) restores.push(request.postDataJSON());
  }; page.on('request', observe);
  await page.getByText('Upload', {exact: true}).click();
  await page.getByLabel('File path', {exact: true}).fill(path); await page.getByLabel('File to upload').setInputFiles({name: 'report.html', mimeType: 'text/html', buffer: original});
  await page.getByRole('button', {name: 'Upload file', exact: true}).click(); await ui(page.locator('#notice')).toContainText('File saved.');
  const first = (await f.db.prepare('SELECT current_revision_id FROM files WHERE path=?').bind(path).first<any>()).current_revision_id;
  expect(writes[0]['if-none-match']).toBe('*'); expect(writes[0]['if-match']).toBeUndefined();
  await page.getByText('Go to folder', {exact: true}).click();
  await page.locator('#file-filter').getByLabel('Folder prefix', {exact: true}).fill('/browser/'); await page.getByRole('button', {name: 'Browse files', exact: true}).click();
  const card = await openFile(path); await ui(card).toContainText('Edited by Owner'); const attachment = await downloaded(await fileAction('Download file'));
  expect(attachment.name).toBe('report.html'); expect(attachment.bytes.equals(original)).toBe(true); expect(await page.evaluate(() => 'filePwned' in window)).toBe(false);
  await (await fileAction('Replace file')).click(); await ui(page.locator('#file-precondition')).toContainText(first);
  await page.getByLabel('File to upload').setInputFiles({name: 'report.txt', mimeType: 'text/plain', buffer: replacement}); await page.getByRole('button', {name: 'Upload file', exact: true}).click();
  const digest = createHash('sha256').update(replacement).digest('hex'); await ui(page.getByRole('alertdialog')).toContainText(first); await ui(page.getByRole('alertdialog')).toContainText(digest); await confirm();
  await ui.poll(async () => (await f.db.prepare('SELECT current_revision_id FROM files WHERE path=?').bind(path).first<any>()).current_revision_id).not.toBe(first);
  await ui(page.locator('#notice')).toContainText('File saved.');
  await card.getByRole('button', {name: 'View raw'}).click(); await ui(card).toContainText(digest); const second = (await f.db.prepare('SELECT current_revision_id FROM files WHERE path=?').bind(path).first<any>()).current_revision_id;
  expect(writes[1]['if-match']).toBe('"' + first + '"'); expect(writes[1]['x-confirm-content-sha256']).toBe(digest);
  await card.getByRole('button', {name: /versions?/i}).click(); await ui(page.locator('#file-history .version-row').first()).toContainText('Current');
  await (await fileAction('Delete file')).click(); await page.getByRole('alertdialog').getByRole('button', {name: 'Cancel', exact: true}).click(); expect(deletes).toHaveLength(0);
  await (await fileAction('Delete file')).click(); await confirm(); await ui(page.locator('#notice')).toContainText('File deleted');
  expect(deletes[0]['if-match']).toBe('"' + second + '"'); expect(deletes[0]['x-confirm-revision']).toBe(second); await ui(card.getByRole('button', {name: 'Download file', exact: true})).toHaveCount(0);
  await ui(page.locator('#file-history')).toContainText('(tombstone)');
  await card.getByRole('button', {name: 'File actions'}).click();
  await ui(page.locator('.file-menu')).toBeVisible();
  await ui(page.locator('.file-menu').getByText('Download file')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const old = page.locator('#file-history');
  await old.locator('.version-row').filter({hasText: 'v1'}).click();
  expect((await downloaded(old.getByRole('button', {name: 'Download revision', exact: true}))).bytes.equals(original)).toBe(true);
  await old.getByRole('button', {name: 'Restore this version', exact: true}).click(); await ui(page.locator('#notice')).toContainText('File restored.');
  expect(restores[0]).toEqual({source_revision: first, expected_revision: second}); expect((await downloaded(await fileAction('Download file'))).bytes.equals(original)).toBe(true);
  const restored = await f.db.prepare('SELECT current_revision_id,deleted_at FROM files WHERE path=?').bind(path).first<any>(); expect(restored.deleted_at).toBeNull(); expect([first, second].includes(restored.current_revision_id)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  page.off('request', observe); await logout(); await ui(page.locator('#file-list')).toHaveCount(0); await ui(page.locator('#file-history')).toHaveCount(0); await ui(page.locator('#upload-path')).toHaveCount(0);
 });
 it('refuses stale replace, delete, and restore preconditions and never refreshes an open upload draft', async () => {
  const path = '/browser/conflict.txt', first = await submitWrite(f.context(), path, new TextEncoder().encode('initial'), 'text/plain', null, key());
  await login('/files?prefix=/browser/'); const card = await openFile(path); await (await fileAction('Replace file')).click();
  await page.getByLabel('File to upload').setInputFiles({name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('stale replacement')});
  await card.getByRole('button', {name: /versions?/i}).click();
  const changed = await submitWrite(f.context(), path, new TextEncoder().encode('new current'), 'text/plain', first.result_revision!, key());
  await page.getByRole('button', {name: 'Refresh now', exact: true}).click(); await page.getByRole('button', {name: 'Upload file', exact: true}).click(); await confirm();
  await ui(page.locator('#notice')).toContainText('The file revision has changed'); await ui(page.locator('#notice')).toContainText('Request'); await ui(page.locator('#file-precondition')).toContainText(first.result_revision!);
  await (await fileAction('Delete file')).click(); await confirm(); await ui(page.locator('#notice')).toContainText('The file revision has changed');
  await card.getByRole('button', {name: 'Back to file'}).click();
  // Reload the list to view the changed revision, then change it again before restore.
  await page.getByText('Go to folder', {exact: true}).click();
  const browsed = page.waitForResponse(response => response.url().includes('/owner/files?'));
  await page.getByRole('button', {name: 'Browse files', exact: true}).click(); await browsed;
  await ui(card.locator('.plain-text')).toHaveText('new current');
  await card.getByRole('button', {name: 'View raw'}).click(); await ui(card).toContainText(changed.result_revision!);
  await card.getByRole('button', {name: /versions?/i}).click();
  const third = await submitWrite(f.context(), path, new TextEncoder().encode('third'), 'text/plain', changed.result_revision!, key());
  const old = page.locator('#file-history');
  await old.locator('.version-row').filter({hasText: 'v1'}).click();
  await old.getByRole('button', {name: 'Restore this version', exact: true}).click(); await ui(page.locator('#notice')).toContainText('The file revision has changed');
  expect((await f.db.prepare('SELECT current_revision_id FROM files WHERE path=?').bind(path).first<any>()).current_revision_id).toBe(third.result_revision);
  await ui(page.locator('#file-precondition')).toContainText(first.result_revision!); await logout();
 });
 it('creates and replaces key policy and value, shows grants and history, and disables use without revealing values', async () => {
  const value = 'disposable-browser-secret-' + key(), replacement = 'disposable-replacement-' + key();
  await login('/secrets'); await page.getByLabel('Secret name', {exact: true}).fill('browser-provider'); await page.getByLabel('Secret value', {exact: true}).fill(value);
  await page.getByLabel('Exact allowed hosts').fill('api.example.com\nother.example.com');
  const created = page.waitForResponse(response => response.url().endsWith('/owner/secrets') && response.request().method() === 'POST');
  await page.getByRole('button', {name: 'Create secret', exact: true}).click(); const response = await created, secret = await response.json(); expect(response.status()).toBe(201);
  await ui(page.locator('#notice')).toContainText('Secret saved'); await ui(page.locator('#secret-value')).toHaveValue(''); expect(JSON.stringify(secret).includes(value)).toBe(false); expect((await page.locator('body').innerText()).includes(value)).toBe(false);
  const card = page.locator('#secret-list article').filter({has: page.getByRole('heading', {name: 'browser-provider', exact: true})});
  await ui(card).toContainText('No agents have a grant'); await ui(card).toContainText('authorization: Bearer [saved value]');
  const agent = await setupAgent(f, false), grants = await agentGrants(f.context(), agent.a.id); await replaceGrants(f.context(), agent.a.id, grants.version, [], [{secret_id: secret.id, read: true}]);
  await nav('Approvals'); await nav('Keys'); await ui(card).toContainText(agent.a.name);
  await card.getByRole('button', {name: 'Edit secret', exact: true}).click(); await ui(page.getByLabel('Replacement value (optional)')).toHaveValue('');
  await page.getByLabel('Credential format').selectOption('plain'); await page.getByLabel('Injection header').fill('x-api-key'); await page.getByLabel('Exact allowed hosts').fill('api.example.com');
  await page.getByRole('button', {name: 'Save secret changes', exact: true}).click(); await ui(card).toContainText('version 2 · value version 1'); await ui(card).toContainText('x-api-key: [saved value]');
  await page.getByLabel('Replacement value (optional)').fill(replacement); await page.getByRole('button', {name: 'Save secret changes', exact: true}).click(); await ui(card).toContainText('version 3 · value version 2'); await ui(page.locator('#secret-value')).toHaveValue('');
  expect((await page.locator('body').innerText()).includes(replacement)).toBe(false);
  await card.getByRole('button', {name: 'Disable secret', exact: true}).click(); await confirm(); await ui(card).toContainText('Disabled · version 4');
  await card.getByRole('link', {name: 'Use history', exact: true}).click(); await ui(page.locator('#audit-filter').getByLabel('Secret name', {exact: true})).toHaveValue('browser-provider');
  await nav('Keys'); await card.getByRole('button', {name: 'Edit secret', exact: true}).click(); await page.getByLabel('Replacement value (optional)').fill('unsaved-disposable-key');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await logout(); await ui(page.locator('#secret-value')).toHaveCount(0); await ui(page.locator('#secret-list')).toHaveCount(0);
  expect((await page.locator('body').innerText()).includes('browser-provider')).toBe(false);
 });
 it('clears replacement input on failed key saves and blocks stale policy edits until reload', async () => {
  const secret = await saveSecret(f.context(), {name: 'stale-key', value: 'disposable-stale-key', hosts: ['api.example.com'], injection_header: 'authorization', scheme: 'bearer'});
  await login('/secrets'); const card = page.locator('#secret-list article').filter({has: page.getByRole('heading', {name: 'stale-key', exact: true})}); await card.getByRole('button', {name: 'Edit secret', exact: true}).click();
  await page.getByLabel('Exact allowed hosts').fill('owner-edited.example.com');
  await saveSecret(f.context(), {name: 'stale-key', hosts: ['changed.example.com'], injection_header: 'authorization', scheme: 'bearer'}, secret.id, secret.version);
  await page.getByLabel('Replacement value (optional)').fill('disposable-failed-replacement'); await page.getByRole('button', {name: 'Save secret changes', exact: true}).click();
  await ui(page.locator('#secret-value')).toHaveValue(''); await ui(page.locator('#notice')).toContainText('Request'); await ui(page.getByRole('button', {name: 'Save secret changes', exact: true})).toBeDisabled();
  await ui(page.getByLabel('Exact allowed hosts')).toHaveValue('owner-edited.example.com'); await page.getByRole('button', {name: 'Reload secret', exact: true}).click();
  await ui(page.getByLabel('Exact allowed hosts')).toHaveValue('changed.example.com'); await ui(page.locator('#secret-value')).toHaveValue(''); await logout();
 });
 it('saves scoped rules, refuses stale Settings saves, reloads, and clears private state from Settings', async () => {
  await saveSecret(f.context(), {name: 'browser-policy', value: 'disposable-policy-key', hosts: ['api.example.com'], injection_header: 'authorization', scheme: 'bearer', enabled: false});
  await login('/policy'); await ui(page.locator('#policy-version')).toContainText('Mandatory approvals: every proxy send');
  await page.getByRole('button', {name: 'Add rule', exact: true}).click(); const rule = page.locator('#policy-rules fieldset');
  await rule.getByLabel('Operation', {exact: true}).selectOption('file.read'); await rule.getByLabel('Folder prefix').fill('/private/');
  await page.getByRole('button', {name: 'Add rule', exact: true}).click(); await rule.nth(1).getByLabel('Operation', {exact: true}).selectOption('secrets.list'); await rule.nth(1).getByLabel('Secret scope').selectOption({label: 'browser-policy (disabled)'});
  const policyRequests: any[] = []; const capture = (request: Request) => {if (request.url().endsWith('/owner/policy') && request.method() === 'PUT') policyRequests.push(request.postDataJSON());}; page.on('request', capture);
  const before = await f.db.prepare('SELECT config_version FROM settings').first<any>();
  await page.getByRole('button', {name: 'Save policy', exact: true}).click(); await confirm(); await ui(page.locator('#notice')).toContainText('Policy saved');
  expect(policyRequests[0].expected_version).toBe(before.config_version); expect(policyRequests[0].rules[0]).toEqual({operation: 'file.read', prefix: '/private/'}); expect(Object.keys(policyRequests[0].rules[1]).sort()).toEqual(['operation', 'secret_id']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await nav('Settings'); await ui(page.locator('#settings-version')).toContainText('Editing version'); await ui(page.locator('#settings')).toContainText('docs/operations.md'); await ui(page.locator('#settings')).toContainText('Audit metadata is kept indefinitely');
  await page.getByLabel('Default approval expiry in minutes').fill('9'); await page.getByLabel('File quota in bytes').fill('209715200'); await page.getByLabel('File history retention in days').fill('10');
  await page.getByRole('button', {name: 'Save settings', exact: true}).click(); await confirm(); await ui(page.locator('#notice')).toContainText('Settings saved');
  const saved = await f.db.prepare('SELECT config_version,approval_ttl,quota_bytes,retention_ms FROM settings').first<any>(); expect(saved).toEqual({config_version: before.config_version + 2, approval_ttl: 9 * 60000, quota_bytes: 209715200, retention_ms: 10 * 86400000});
  expect((await owner('settings', 'PATCH', {expected_version: saved.config_version, approval_ttl: 8 * 60000})).status).toBe(200);
  await page.getByLabel('Default approval expiry in minutes').fill('7'); await page.getByRole('button', {name: 'Refresh now', exact: true}).click();
  await page.getByRole('button', {name: 'Save settings', exact: true}).click(); await confirm(); await ui(page.locator('#notice')).toContainText('This version has changed'); await ui(page.locator('#notice')).toContainText('Request');
  await ui(page.getByLabel('Default approval expiry in minutes')).toHaveValue('7'); await ui(page.getByRole('button', {name: 'Save settings', exact: true})).toBeDisabled();
  expect((await f.db.prepare('SELECT approval_ttl FROM settings').first<any>()).approval_ttl).toBe(8 * 60000);
  await page.getByRole('button', {name: 'Reload settings', exact: true}).click(); await ui(page.getByLabel('Default approval expiry in minutes')).toHaveValue('8');
  await nav('Policy'); await rule.getByRole('button', {name: 'Remove rule', exact: true}).first().click(); await rule.getByRole('button', {name: 'Remove rule', exact: true}).first().click();
  await page.getByRole('button', {name: 'Save policy', exact: true}).click(); await confirm(); await ui(page.locator('#notice')).toContainText('Policy saved'); expect((await f.db.prepare('SELECT count(*) AS n FROM approval_rules').first<any>()).n).toBe(0);
  await nav('Settings'); await ui(page.locator('#settings-version')).toContainText('Editing version ' + (saved.config_version + 2) + '.'); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', {name: 'Sign out of this locker', exact: true}).click(); await ui(page.getByRole('heading', {name: 'Sign in to your locker'})).toBeVisible();
  await ui(page.locator('#settings-version')).toHaveCount(0); await ui(page.locator('#settings-quota')).toHaveCount(0); expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]); page.off('request', capture);
 });
 it('keeps maintenance controls available and refuses stale extra rules until explicit reload', async () => {
  await login('/settings'); await ui(page.locator('#settings-version')).toContainText('Editing version');
  await page.getByLabel('Maintenance mode:').check(); await page.getByRole('button', {name: 'Save settings', exact: true}).click(); await confirm(); await ui(page.locator('#notice')).toContainText('Settings saved');
  expect((await f.db.prepare('SELECT maintenance FROM settings').first<any>()).maintenance).toBe(1);
  await page.getByLabel('Maintenance mode:').uncheck(); await page.getByRole('button', {name: 'Save settings', exact: true}).click(); await confirm(); await ui(page.locator('#notice')).toContainText('Settings saved');
  expect((await f.db.prepare('SELECT maintenance FROM settings').first<any>()).maintenance).toBe(0);
  await nav('Policy'); await page.getByRole('button', {name: 'Add rule', exact: true}).click(); await page.locator('#policy-rules').getByLabel('Folder prefix').fill('/draft/');
  const version = (await f.db.prepare('SELECT config_version FROM settings').first<any>()).config_version;
  expect((await owner('policy', 'PUT', {expected_version: version, rules: [{operation: 'file.read', prefix: '/changed/'}]})).status).toBe(200);
  await page.getByRole('button', {name: 'Save policy', exact: true}).click(); await confirm(); await ui(page.locator('#notice')).toContainText('This version has changed'); await ui(page.getByRole('button', {name: 'Save policy', exact: true})).toBeDisabled();
  await ui(page.locator('#policy-rules').getByLabel('Folder prefix')).toHaveValue('/draft/'); await page.getByRole('button', {name: 'Reload policy', exact: true}).click(); await ui(page.locator('#policy-rules').getByLabel('Folder prefix')).toHaveValue('/changed/');
  await logout();
 });
 it('filters, pages, follows action history, and exports all matching audit events as JSONL and CSV', async () => {
  const agent = await setupAgent(f), path = '/mine/audit.txt', file = await submitWrite(agent.c, path, new TextEncoder().encode('audit'), 'text/plain', null, key());
  const deletion = await submitDelete(agent.c, path, file.result_revision!, key());
  // More than one API page, containing untrusted text, with an exact trace filter.
  // Chromium trims fractional trailing zeroes; Playwright fill checks the exact
  // serialized value. Keep a stable millisecond part while testing precision.
  const trace = key(), start = Math.floor((Date.now() - 60000) / 1000) * 1000 + 123;
  await f.db.batch(Array.from({length: 55}, (_, index) => f.db.prepare("INSERT INTO audit_events(request_id,actor_kind,actor_name,operation,target,decision,result,reason_code) VALUES(?,'owner',?,'file.read',?,'allow','read','read')").bind(trace, '=FORMULA <img src=x onerror=window.auditPwned=1>\u202e', '/audit/' + index)));
  await login('/audit?request_id=' + trace + '&include_routine=true'); const filters = page.locator('#audit-filter');
  await ui(filters.getByLabel('Request ID', {exact: true})).toHaveValue(trace); await ui(page.locator('#audit-events tbody tr')).toHaveCount(50);
  await page.getByRole('button', {name: 'Older events', exact: true}).click(); await ui(page.locator('#audit-events tbody tr')).toHaveCount(55); await ui(page.getByRole('button', {name: 'Older events', exact: true})).toHaveCount(0);
  const jsonl = await downloaded(page.getByRole('button', {name: 'Export JSONL', exact: true})); expect(jsonl.name).toBe('agent-locker-audit.jsonl'); const events = jsonl.bytes.toString().trim().split('\n').map(line => JSON.parse(line)); expect(events).toHaveLength(55); expect(events.every(event => event.request_id === trace)).toBe(true);
  const csv = await downloaded(page.getByRole('button', {name: 'Export CSV', exact: true})); expect(csv.bytes.toString()).toContain("'=FORMULA"); expect(await page.evaluate(() => 'auditPwned' in window)).toBe(false); await ui(page.locator('#audit-events')).toContainText('\\u202e');
  await filters.getByLabel('Exact file path', {exact: true}).fill('/audit/1'); await page.getByRole('button', {name: 'Apply filters', exact: true}).click(); await ui(page.locator('#audit-events tbody tr')).toHaveCount(1);
  await filters.getByLabel('Exact file path', {exact: true}).fill(''); await filters.getByLabel('Request ID', {exact: true}).fill(''); await filters.getByLabel('Action ID', {exact: true}).fill(deletion.id); await page.getByRole('button', {name: 'Apply filters', exact: true}).click();
  await ui(page.locator('#audit-events')).toContainText(deletion.id); await page.locator('#audit-events').getByRole('link', {name: 'Action: ' + deletion.id, exact: true}).first().click(); await ui(filters.getByLabel('Action ID', {exact: true})).toHaveValue(deletion.id);
  expect((await downloaded(page.getByRole('button', {name: 'Export JSONL', exact: true}))).bytes.toString().trim().split('\n').map(line => JSON.parse(line)).every(event => event.action_id === deletion.id)).toBe(true);
  await page.getByRole('button', {name: 'Clear filters', exact: true}).click(); await ui(page).toHaveURL(origin + '/audit?include_routine=false'); await ui(filters.getByLabel('Action ID', {exact: true})).toHaveValue('');
  await filters.getByLabel('Folder prefix', {exact: true}).fill('/unsaved/'); await page.getByRole('button', {name: 'Clear filters', exact: true}).click(); await ui(filters.getByLabel('Folder prefix', {exact: true})).toHaveValue('');
  await filters.getByLabel('Folder prefix', {exact: true}).fill('/audit/'); await filters.getByLabel('Operation', {exact: true}).fill('file.read'); await filters.getByLabel('Decision', {exact: true}).fill('allow'); await filters.getByLabel('Outcome', {exact: true}).fill('read');
  const localStart = await page.evaluate(value => new Date(value - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0, 23), start); await filters.getByLabel('From', {exact: true}).fill(localStart);
  await page.getByRole('button', {name: 'Apply filters', exact: true}).click(); await ui(page.locator('#audit-events tbody tr')).toHaveCount(50); const params = new URL(page.url()).searchParams; expect(params.get('from')).toBe(String(start)); expect(params.get('prefix')).toBe('/audit/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await logout(); await ui(page.locator('#audit-events')).toHaveCount(0);
 });
 it('renders the activity feed with shareable filters, grouped reads, exact undo and raw refusal details', async () => {
  const {a,c,t} = await setupAgent(f,false), path = '/mine/projects/plan.md';
  const write = (path: string, text: string, revision: string | null = null) => submitWrite(c,path,new TextEncoder().encode(text),'text/markdown',revision,key());
  const initial = await write(path, 'First draft');
  await write(path,'Second draft',initial.result_revision!);
  await write('/mine/projects/agenda.md','Agenda');
  const get = async (route: string) => {
   const response = await f.runtime.dispatchFetch(origin + '/api/v1/' + route, {headers:{authorization:'Bearer ' + t.token}});
   const body = await response.text(); return {status:response.status,body};
  };
  expect((await get('files/content?path=' + path)).status).toBe(200);
  expect((await get('files/content?path=/mine/projects/agenda.md')).status).toBe(200);
  expect((await get('files/content?path=/private/notes.txt')).status).toBe(403);
  expect((await get('files/search?q=draft&prefix=/mine/projects/')).status).toBe(200);
  await login('/activity');
  const rows = page.locator('.activity-row'), action = page.getByLabel('Action',{exact:true});
  await page.getByLabel('Agent',{exact:true}).selectOption(a.id);
  await ui(rows).toHaveCount(6);
  await ui(rows.filter({hasText:'read 2 files in /mine/projects/'})).toHaveCount(1);
  await ui(rows.filter({hasText:'created plan.md in /mine/projects/'})).toHaveCount(1);
  await ui(rows.filter({hasText:'edited plan.md'})).toHaveCount(1);
  await action.selectOption('denied'); await ui(rows).toHaveCount(1);
  await ui(rows).toContainText('Not shared'); await ui(rows).toHaveClass(/is-denied/);
  await rows.first().focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await ui(dialog.getByText('Event details')).toBeVisible(); await ui(dialog.locator('pre')).toBeHidden();
  await dialog.getByText('Event details').click(); await ui(dialog.locator('pre')).toContainText('access_denied');
  await page.keyboard.press('Escape'); await ui(rows).toBeFocused();
  await action.selectOption('search');
  const folder = page.getByLabel('Folder prefix'); await folder.fill('/mine/projects/'); await folder.press('Enter');
  await ui(rows).toHaveCount(1); await ui(rows).toContainText('searched /mine/projects/');
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({agent:a.id,action:'search',prefix:'/mine/projects/'});
  await action.selectOption('write'); await ui(rows).toHaveCount(3);
  await rows.first().focus(); await page.keyboard.press('ArrowDown'); await ui(rows.nth(1)).toBeFocused();
  await page.keyboard.press('Enter'); await ui(dialog.locator('.removed')).toContainText('First draft');
  await ui(dialog.locator('.added')).toContainText('Second draft');
  await dialog.getByRole('button',{name:'Undo'}).click(); await confirm(); await ui(dialog).toHaveCount(0);
  expect((await get('files/content?path=' + path)).body).toBe('First draft');
  await expectNoPageOverflow(page); await logout();
 });
 it('opens the per-agent page with historical authorship and disables the next request before Undo', async () => {
  const {a,c,t} = await setupAgent(f,false), path = '/mine/brief.txt';
  const initial = await submitWrite(c,path,new TextEncoder().encode('First draft'),'text/plain',null,key());
  await submitWrite(f.context(),path,new TextEncoder().encode('New owner draft'),'text/plain',initial.result_revision!,key());
  const version = (await f.db.prepare('SELECT config_version FROM settings').first<any>()).config_version;
  await share(f.context(),{resource:'/mine/private/',expectedVersion:version,changes:[{agentId:a.id,level:'blocked'}]},key());
  const get = async () => {
   const response = await f.runtime.dispatchFetch(origin + '/api/v1/files/content?path=' + path, {headers:{authorization:'Bearer ' + t.token}});
   await response.arrayBuffer(); return response.status;
  };
  await f.db.batch(Array.from({length:21}, () => f.db.prepare("INSERT INTO audit_events(request_id,actor_kind,agent_id,actor_name,operation,target,decision,result,reason_code) VALUES(?,'agent',?,?,'files.list','/mine/','allow','listed','listed')").bind(key(),a.id,a.name)));
  expect(await get()).toBe(200);
  await login('/agents/' + a.id);
  const profile = page.locator('.agent-profile');
  await ui(profile.getByRole('heading',{name:a.name,exact:true})).toBeVisible();
  await ui(profile).toContainText('Last seen just now'); await ui(profile).toContainText('Can edit');
  await ui(profile).toContainText('Blocked');
  await ui(profile.getByRole('link',{name:/brief.txt/})).toContainText('Created');
  await ui(profile.locator('.activity-row')).toHaveCount(20);
  await ui(page.locator('[data-primary]:visible')).toHaveCount(1);
  await expectNoPageOverflow(page);
  await profile.getByRole('button',{name:'Disable agent'}).click();
  await ui(profile.locator('.agent-state')).toHaveText('disabled');
  expect(await get()).toBe(403);
  const denied = await f.db.prepare("SELECT reason_code,token_id FROM audit_events WHERE agent_id=? AND decision='deny'").bind(a.id).all();
  expect(denied.results).toEqual([{reason_code:'agent_disabled',token_id:t.id}]);
  await page.getByRole('button',{name:'Undo',exact:true}).click();
  await ui(profile.locator('.agent-state')).toHaveText('enabled'); expect(await get()).toBe(200);
  await profile.getByRole('link',{name:'See all'}).click();
  await ui(page).toHaveURL(origin + '/activity?agent=' + a.id); await ui(page.locator('.activity-row.is-denied')).toContainText('Agent off');
  await page.goBack(); await ui(profile).toBeVisible();
  await profile.getByRole('button',{name:'Disable agent'}).click();
  await ui(profile.locator('.agent-state')).toHaveText('disabled');
  expect((await owner('agents/' + a.id,'PATCH',{status:'disabled'})).status).toBe(200);
  const response = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith('/agents/' + a.id));
  await page.getByRole('button',{name:'Undo',exact:true}).click();
  expect((await response).status()).toBe(409); expect(await get()).toBe(403);
  await logout();
 });
});
