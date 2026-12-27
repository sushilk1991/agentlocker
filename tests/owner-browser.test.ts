import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { askEverywhere, database } from './helpers';
import { browserMatrix } from './browser-helpers';
import { setupAgent, key } from './approval-helpers';
import { submitWrite, submitDelete } from '../src/file-actions';
import { submitProxy } from '../src/proxy';
import { replaceGrants } from '../src/agents';
import { agentGrants } from '../src/owner';
import { saveSecret } from '../src/secrets';

let f:Awaited<ReturnType<typeof database>>,page:Page;
// Every page has its own context, so one browser serves the whole file.
let browser: Browser;
beforeAll(async () => {browser = await chromium.launch({headless: true, args: ['--disable-features=MacAppCodeSignClone']});});
afterAll(async () => {await browser?.close();});
const origin='http://127.0.0.1:' + (Number(process.env.AL_TEST_PORT_BASE ?? 18765) + 0);
async function loginReact() {
 await page.goto(origin+'/approvals'); await page.getByLabel('Owner token', {exact:true}).fill(f.env.OWNER_TOKEN);
 await page.getByRole('button', {name:'Sign in',exact:true}).click();
 await ui(page.getByRole('heading', {name:'Approvals',exact:true})).toBeVisible();
}
async function signOutReact() {
 if (await page.getByRole('button', {name:'Open navigation'}).isVisible()) await page.getByRole('button', {name:'Open navigation'}).click();
 await page.getByRole('button', {name:'Sign out',exact:true}).click();
 await ui(page.getByRole('heading', {name:'Sign in to your locker'})).toBeVisible();
}

describe.each(browserMatrix)('React owner approvals at $width px in $theme with real Worker, D1, R2', ({width, theme}) => {
 beforeAll(async () => {f=await database(true,true,undefined,origin);await askEverywhere(f.db);page=await browser.newPage({viewport:{width,height:900},colorScheme:theme,reducedMotion:'reduce'});page.setDefaultTimeout(5000);});
 beforeEach(async () => {if (page.url().startsWith(origin)) await page.evaluate(() => localStorage.removeItem('locker-theme'));});
 afterAll(async () => {await page?.close();await f?.runtime.dispose();});
 it('sets up, keeps credentials in memory, persists only theme, navigates, and clears sign-out state', async () => {
  await f.db.prepare('UPDATE settings SET setup_complete=0').run();
  const errors: string[]=[];page.on('pageerror', error=>errors.push(error.message));
  await page.addInitScript(()=>{(window as any).cspViolations=[];document.addEventListener('securitypolicyviolation', e=>(window as any).cspViolations.push(e.violatedDirective));});
  await page.goto(origin+'/approvals');await page.getByLabel('Owner token',{exact:true}).fill(f.env.OWNER_TOKEN);await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await ui(page.getByRole('heading',{name:'Set up your locker'})).toBeVisible();
  await page.getByLabel('I saved my owner token').check();await page.getByRole('button',{name:'Confirm and finish setup'}).click();
  await ui(page.getByRole('heading',{name:'Approvals',exact:true})).toBeVisible();
  await ui(page.getByText('All clear for now')).toBeVisible();
  expect(await page.evaluate(()=>({local:Object.keys(localStorage),session:Object.keys(sessionStorage),cookies:document.cookie}))).toEqual({local:[],session:[],cookies:''});
  expect(await page.locator('body').innerText()).not.toContain(f.env.OWNER_TOKEN);expect(page.url()).not.toContain(f.env.OWNER_TOKEN);
  if(width===390) {
   const menu=page.getByRole('button',{name:'Open navigation'});
   await menu.click();await ui(page.getByRole('dialog',{name:'Workspace navigation'})).toBeVisible();
   await page.keyboard.press('Escape');await ui(menu).toBeFocused();await menu.click();
  }
  await page.getByRole('button',{name:'Theme: system. Switch to light'}).click();
  await page.getByRole('button',{name:'Theme: light. Switch to dark'}).click();
  expect(await page.evaluate(()=>document.documentElement.classList.contains('dark'))).toBe(true);
  await page.getByRole('link',{name:'Files',exact:true}).click();await ui(page.getByText('Upload',{exact:true})).toBeVisible();
  if(width===390)await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('link',{name:/^Activity/}).click();await page.getByLabel('Activity options').click();await page.getByRole('link',{name:'Approvals',exact:true}).click();await ui(page.getByRole('heading',{name:'Review requests'})).toBeVisible();

  await signOutReact();await page.reload();await ui(page.getByRole('heading',{name:'Sign in to your locker'})).toBeVisible();
  expect(await page.evaluate(()=>localStorage.getItem('locker-theme'))).toBe('dark');
  expect(await page.evaluate(()=>(window as any).cspViolations)).toEqual([]);expect(errors).toEqual([]);
 });
 it('shows a rejected sign-in and clears an authenticated session on a later 401', async () => {
  await page.goto(origin);await page.getByLabel('Owner token',{exact:true}).fill('disposable-invalid-token');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();await ui(page.locator('#notice')).toContainText('Request');
  await ui(page.getByLabel('Owner token',{exact:true})).toHaveValue('');
  await loginReact();await ui(page.getByRole('button',{name:'Refresh now'})).toHaveAttribute('title',/^Last refreshed/);
  await page.route('**/owner/overview?**',route=>route.fulfill({status:401,json:{error:{message:'Unauthorized'},request_id:'test-session-ended'}}));
  await page.getByRole('button',{name:'Refresh now',exact:true}).click();
  await ui(page.getByRole('heading',{name:'Sign in to your locker'})).toBeVisible();
  await ui(page.locator('#approval-list')).toHaveCount(0);await page.unroute('**/owner/overview?**');
 });
 it('recovers from a failed route chunk without exposing error details or keeping the session', async () => {
  await page.route('**/assets/files-*.js', route=>route.fulfill({contentType:'text/javascript',body:'throw new Error("PRIVATE_ERROR_SENTINEL")'}));
  await loginReact();
  if(width===390)await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('link',{name:'Files',exact:true}).click();
  await ui(page.getByRole('heading',{name:'This page could not load'})).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('PRIVATE_ERROR_SENTINEL');
  await ui(page.locator('#approval-list')).toHaveCount(0);
  await page.unroute('**/assets/files-*.js');
  await page.getByRole('button',{name:'Reload and sign in'}).click();
  await ui(page.getByRole('heading',{name:'Sign in to your locker'})).toBeVisible();
  await loginReact();await ui(page.getByRole('heading',{name:'Review requests'})).toBeVisible();await signOutReact();
 });
 it('creates and manages an agent, one-time task tokens, exact folder/key grants, and revocation', async () => {
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
  const firstKey=await saveSecret(f.context(),{name:'ui-key-'+key(),value:'disposable-ui-key',hosts:['api.example.com'],injection_header:'Authorization',scheme:'bearer'});
  const disabledKey=await saveSecret(f.context(),{name:'ui-disabled-'+key(),value:'disposable-disabled-key',hosts:['other.example.com'],injection_header:'X-Api-Key',scheme:'plain',enabled:false});
  let keyPages=0;
  await page.route('**/owner/secrets?**', route=>{
   keyPages++;
   return route.fulfill({json:new URL(route.request().url()).searchParams.has('cursor')?{secrets:[disabledKey],cursor:null}:{secrets:[firstKey],cursor:'test-next-page'}});
  });
  await loginReact();
  if(width===390)await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('link',{name:'Agents',exact:true}).click();
  const name='UI agent <img src=x onerror=window.agentPwned=1> '+key();
  await page.getByRole('button',{name:'Create agent',exact:true}).click();
  let dialog=page.getByRole('dialog');
  await dialog.getByLabel('Agent name',{exact:true}).fill(name);await dialog.getByLabel('Description (optional)').fill('Scoped coding task');
  await dialog.getByRole('button',{name:'Create agent',exact:true}).click();
  dialog=page.getByRole('dialog');await ui(dialog.getByRole('heading',{name,exact:true})).toBeVisible();
  const agent=await f.db.prepare('SELECT id,status FROM agents WHERE name=?').bind(name).first<any>();expect(agent.status).toBe('disabled');
  await ui(dialog.getByRole('button',{name:'Enable '+name,exact:true})).toBeDisabled();
  await dialog.getByLabel('Task token label',{exact:true}).fill('Fix browser bug');await dialog.getByLabel('Lifetime in hours (max 720)').fill('1');
  await dialog.getByRole('button',{name:'Issue token',exact:true}).click();await ui(page.locator('#issued-token')).toHaveText(/^al_[a-f0-9]{64}$/);
  await dialog.getByRole('button',{name:'Copy token',exact:true}).click();
  await ui(page.getByText('Token copied. Keep it private.',{exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'Hide token',exact:true}).click();await ui(page.locator('#issued-token')).toHaveCount(0);
  const editor=page.locator('#grant-editor');
  await editor.getByRole('button',{name:'Add folder',exact:true}).click();await editor.getByLabel('Folder prefix',{exact:true}).fill('/');await editor.getByLabel('read',{exact:true}).check();
  await ui(editor).toContainText('Root access covers every file');
  await editor.getByRole('button',{name:'Add folder',exact:true}).click();
  await editor.getByLabel('Folder prefix',{exact:true}).nth(1).fill('/work/');await editor.getByLabel('write',{exact:true}).nth(1).check();
  const date='2030-01-02T03:04:05.123';await editor.getByLabel('Folder expires (optional)',{exact:true}).nth(1).fill(date);
  await editor.getByRole('checkbox',{name:firstKey.name,exact:true}).check();await editor.getByRole('checkbox',{name:disabledKey.name,exact:false}).check();
  await editor.getByLabel('Key grant expires (optional) · '+firstKey.name,{exact:true}).fill(date);
  await editor.getByRole('button',{name:'Save reviewed grants',exact:true}).click();await ui(page.getByRole('alertdialog')).toContainText('Grant root folder access?');
  await page.getByRole('alertdialog').getByRole('button',{name:'Cancel',exact:true}).click();
  expect((await agentGrants(f.context(),agent.id)).folders).toHaveLength(0);
  await editor.getByRole('button',{name:'Save reviewed grants',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision',exact:true}).click();
  await ui(editor.getByRole('button',{name:'Enable '+name,exact:true})).toBeEnabled();
  const saved=await agentGrants(f.context(),agent.id);expect(saved.folders).toHaveLength(2);expect(saved.secrets).toHaveLength(2);
  expect(saved.effective.secrets.map((s:any)=>s.secret_id)).toEqual([firstKey.id]);
  const narrow=saved.folders.find((g:any)=>g.prefix==='/work/')!;expect([narrow.read,narrow.write,narrow.delete]).toEqual([0,1,0]);
  expect(narrow.expires_at).toBe(await page.evaluate(value=>new Date(value).getTime(),date));expect(keyPages).toBe(2);
  await editor.getByText('Effective grants now',{exact:false}).click();await ui(editor.locator('pre')).toContainText('/work/');
  await editor.getByRole('button',{name:'Enable '+name,exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision',exact:true}).click();
  await ui(dialog.getByRole('button',{name:'Disable agent',exact:true})).toBeEnabled();
  await dialog.getByRole('button',{name:'Disable agent',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Cancel',exact:true}).click();
  expect((await f.db.prepare('SELECT status FROM agents WHERE id=?').bind(agent.id).first<any>()).status).toBe('enabled');
  await dialog.getByRole('button',{name:'Disable agent',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision',exact:true}).click();
  await ui(editor.getByRole('button',{name:'Enable '+name,exact:true})).toBeEnabled();
  await dialog.getByRole('button',{name:'Revoke Fix browser bug',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision',exact:true}).click();
  await ui(dialog.getByRole('button',{name:'Revoke Fix browser bug',exact:true})).toHaveCount(0);
  await dialog.getByLabel('Task token label',{exact:true}).fill('Rotate task');await dialog.getByRole('button',{name:'Issue token',exact:true}).click();await ui(page.locator('#issued-token')).toBeVisible();
  await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();await ui(page.locator('#issued-token')).toHaveCount(0);
  await page.getByRole('button',{name:'Manage '+name,exact:true}).click();await ui(page.locator('#issued-token')).toHaveCount(0);
  await ui(dialog.getByRole('link',{name:'View agent activity',exact:true})).toHaveAttribute('href','/audit?agent_id='+agent.id);
  await dialog.getByRole('button',{name:'Revoke agent',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision',exact:true}).click();
  await ui(dialog.getByRole('button',{name:'Issue token',exact:true})).toHaveCount(0);await ui(editor.getByRole('button',{name:'Save reviewed grants',exact:true})).toBeDisabled();
  expect((await f.db.prepare('SELECT COUNT(*) AS n FROM agent_tokens WHERE agent_id=? AND revoked_at IS NULL').bind(agent.id).first<any>()).n).toBe(0);
  expect(await page.evaluate(()=>('agentPwned' in window))).toBe(false);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();await page.unroute('**/owner/secrets?**');await signOutReact();
  expect(await page.locator('body').innerText()).not.toContain(name);
 });
 it('preserves grant edits after a version conflict and requires reload before saving again', async () => {
  const agent=await setupAgent(f);await loginReact();
  if(width===390)await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('link',{name:'Agents',exact:true}).click();await page.getByRole('button',{name:'Manage '+agent.a.name,exact:true}).click();
  const editor=page.locator('#grant-editor');await ui(editor.getByLabel('Folder prefix',{exact:true})).toHaveValue('/mine/');
  await editor.getByLabel('Folder prefix',{exact:true}).fill('/edited/');
  const current=await agentGrants(f.context(),agent.a.id);await replaceGrants(f.context(),agent.a.id,current.version,[{prefix:'/changed/',read:true,write:false,delete:false}],[]);
  await editor.getByRole('button',{name:'Save reviewed grants',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision',exact:true}).click();
  await ui(editor.getByRole('alert')).toContainText('Reload grants');await ui(editor.getByLabel('Folder prefix',{exact:true})).toHaveValue('/edited/');
  await ui(editor.getByRole('button',{name:'Save reviewed grants',exact:true})).toBeDisabled();
  await editor.getByRole('button',{name:'Reload grants',exact:true}).click();await ui(editor.getByLabel('Folder prefix',{exact:true})).toHaveValue('/changed/');
  await ui(editor.getByRole('button',{name:'Save reviewed grants',exact:true})).toBeEnabled();
  await page.getByRole('dialog').getByRole('button',{name:'Close dialog',exact:true}).click();await signOutReact();
 });
 it('loads complete inert request data before approval and applies an explicit batch decision',async()=>{
  const agent=await setupAgent(f),body='a'.repeat(7000)+'\nDANGEROUS_SUFFIX <script>window.pwned=1</script>\u001b\u202e';
  const pending=await submitProxy(agent.c,{secret:agent.secret.name,url:'https://api.example.com/send?complete=tail',method:'POST',body_text:body},key());
  const file=await submitWrite(agent.c,'/mine/review.bin',new Uint8Array([0,255,1,128]),'application/octet-stream',null,key());
  const deletion=await submitDelete(agent.c,'/mine/review.bin',file.result_revision!,key());
  await loginReact();
  await ui(page.locator('#approval-list input[type=checkbox]:checked')).toHaveCount(0);
  await page.route('**/owner/approvals/*/content',async route=>{await new Promise(r=>setTimeout(r,250));await route.continue();});
  await page.locator('#approval-list label').filter({hasText:pending.target??'proxy.request'}).getByRole('checkbox').check();
  await ui(page.getByRole('button',{name:'Approve 1 selected',exact:true})).toBeEnabled();
  await ui(page.locator('#review-list')).toContainText('DANGEROUS_SUFFIX');await ui(page.locator('#review-list')).toContainText('\\u202e');
  await ui(page.locator('#review-list')).toContainText('Credential placeholder:');expect(await page.evaluate(()=>('pwned' in window))).toBe(false);
  await page.locator('#approval-list label').filter({hasText:'file.delete'}).getByRole('checkbox').check();
  await ui(page.getByRole('button',{name:'Approve 2 selected',exact:true})).toBeDisabled();await ui(page.getByRole('button',{name:'Approve 2 selected',exact:true})).toBeEnabled();
  await ui(page.locator('#review-list')).toContainText('AP8BgA==');

  await page.getByRole('button',{name:'Deny 2 selected',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision'}).click();
  await ui(page.locator('#decision-result')).toContainText('denied');
  const rows=await f.db.prepare('SELECT status FROM actions WHERE id IN(?,?)').bind(pending.id,deletion.id).all<any>();expect(rows.results.map(r=>r.status)).toEqual(['denied','denied']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await signOutReact();await ui(page.locator('#review-list')).toHaveCount(0);
 });
 it('compares the exact prior revision before raw data and blocks a corrupted original',async()=>{
  const agent=await setupAgent(f),path='/mine/changes.txt',encode=(s:string)=>new TextEncoder().encode(s);
  const first=await submitWrite(agent.c,path,encode('Title\nold text\nEnd'),'text/plain',null,key());
  await submitWrite(agent.c,path,encode('Title\nnew text\nEnd'),'text/plain',first.result_revision!,key());
  await loginReact();
  const select=page.locator('#approval-list label').filter({hasText:path}).getByRole('checkbox');
  await select.check();
  const changes=page.getByRole('region',{name:'Changes'});
  await ui(changes).toContainText('− old text');await ui(changes).toContainText('+ new text');
  await ui(changes).not.toContainText('Title');
  const raw=page.getByText('View raw',{exact:true});
  await raw.click();await ui(page.locator('#review-list details[open]').first()).toContainText('new text');
  await signOutReact();
  await page.route('**/files/revisions/*/content',route=>route.fulfill({status:200,body:'corrupted'}));
  await loginReact();await select.check();
  await ui(page.locator('#review-list')).toContainText('Original file bytes do not match');
  await page.unroute('**/files/revisions/*/content');
  await ui(page.getByRole('button',{name:'Approve this request',exact:true})).toBeDisabled();
  await signOutReact();
 });
 it('loads and verifies a complete 10 MiB replacement without hiding its tail',async()=>{
  const agent=await setupAgent(f),path='/mine/large.txt',tail='DANGEROUS_REPLACEMENT_SUFFIX';
  const initial=await submitWrite(agent.c,path,new TextEncoder().encode('original'),'text/plain',null,key());
  const bytes=new Uint8Array(10*1024*1024).fill(97);bytes.set(new TextEncoder().encode(tail),bytes.length-tail.length);
  const pending=await submitWrite(agent.c,path,bytes,'text/plain',initial.result_revision!,key());
  await loginReact();
  await page.locator('#approval-list label').filter({hasText:path}).getByRole('checkbox').check();
  await ui(page.getByRole('button',{name:'Approve 1 selected',exact:true})).toBeEnabled({timeout:10000});
  await page.getByText('UTF-8 text: all 214 sections, including the final bytes',{exact:true}).click();
  const textSections=page.locator('#review-list details').filter({has:page.getByText('UTF-8 text: all 214 sections, including the final bytes',{exact:true})}).first();
  await textSections.getByText('Section 214 of 214 · text positions 10469377–10485760 of 10485760',{exact:true}).click();
  await ui(page.locator('#review-list pre').filter({hasText:'DANGEROUS_REPLACEMENT_SUFFIX'})).toContainText('DANGEROUS_REPLACEMENT_SUFFIX');
  const content=page.waitForEvent('download');await page.getByRole('button',{name:'Download complete content',exact:true}).click();
  const saved=await (await content).path();const {readFile}=await import('node:fs/promises');expect((await readFile(saved!)).equals(Buffer.from(bytes))).toBe(true);
  await page.getByRole('button',{name:'Approve this request',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision'}).click();
  await ui(page.locator('#decision-result')).toContainText('ready');
  await ui.poll(async()=> (await f.db.prepare('SELECT status FROM actions WHERE id=?').bind(pending.id).first<any>()).status).toBe('succeeded');
  await page.getByRole('button',{name:'Refresh now',exact:true}).click();
  await ui(page.locator('#review-list .badge')).toHaveText('succeeded');
  await page.getByLabel('Show approvals',{exact:true}).selectOption('approved');
  await ui(page.locator('#approval-list')).toContainText('Decision: approved');
  await ui(page.locator('#review-list pre').filter({hasText:tail})).toContainText(tail);
  await signOutReact();
 });
 it('blocks approval when the displayed action digest fails verification',async()=>{
  const agent=await setupAgent(f),pending=await submitProxy(agent.c,{secret:agent.secret.name,url:'https://api.example.com/review',method:'GET'},key());
  await page.route('**/owner/approvals/'+pending.approval_id,async route=>{const response=await route.fetch();const data=await response.json();data.digest='0'.repeat(64);await route.fulfill({response,json:data});});
  await loginReact();
  await page.locator('#approval-list label').filter({hasText:'proxy.request'}).getByRole('checkbox').check();
  await ui(page.locator('#review-list')).toContainText('Action digest does not match');
  await ui(page.getByRole('button',{name:'Approve 1 selected',exact:true})).toBeDisabled();
  expect((await f.db.prepare('SELECT status FROM actions WHERE id=?').bind(pending.id).first<any>()).status).toBe('pending');
  await page.unroute('**/owner/approvals/'+pending.approval_id);await signOutReact();
 });
 it('blocks tampered content, permits denial, and leaves the file unchanged', async () => {
  const agent=await setupAgent(f),path='/mine/tamper.bin';
  const initial=await submitWrite(agent.c,path,new Uint8Array([1,2,3]),'application/octet-stream',null,key());
  const pending=await submitDelete(agent.c,path,initial.result_revision!,key());
  await page.route('**/owner/approvals/'+pending.approval_id+'/content',route=>route.fulfill({status:200,body:Buffer.from([9,9,9])}));
  await loginReact();await page.locator('#approval-list label').filter({hasText:path}).getByRole('checkbox').check();
  await ui(page.locator('#review-list')).toContainText('File bytes do not match');
  await ui(page.getByRole('button',{name:'Approve this request',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Deny this request',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Cancel',exact:true}).click();
  expect((await f.db.prepare('SELECT status FROM actions WHERE id=?').bind(pending.id).first<any>()).status).toBe('pending');
  await page.getByRole('button',{name:'Deny this request',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision'}).click();
  await ui(page.locator('#decision-result')).toContainText('denied');
  expect((await f.db.prepare('SELECT deleted_at FROM files WHERE path=?').bind(path).first<any>()).deleted_at).toBeNull();
  expect(await page.evaluate(()=>(window as any).cspViolations)).toEqual([]);
  await page.unroute('**/owner/approvals/'+pending.approval_id+'/content');await signOutReact();
 });
 it('never stamps a partly failed denial as approved',async()=>{
  const agent=await setupAgent(f),pending=[];
  for(const n of [1,2])pending.push(await submitProxy(agent.c,{secret:agent.secret.name,url:'https://api.example.com/stamp/'+n,method:'GET'},key()));
  await loginReact();
  for(const box of await page.locator('#approval-list label').filter({hasText:'proxy.request'}).getByRole('checkbox').all())await box.check();
  await page.getByRole('button',{name:'Deny 2 selected',exact:true}).click();
  const {digest}=(await f.db.prepare('SELECT digest FROM actions WHERE id=?').bind(pending[0].id).first<any>());
  await f.runtime.dispatchFetch(origin+'/api/v1/owner/approvals/'+pending[0].approval_id+'/decision',{method:'POST',headers:{authorization:'Bearer '+f.env.OWNER_TOKEN,'content-type':'application/json','idempotency-key':key()},body:JSON.stringify({digest,decision:'deny',reason:'Decided on the phone'})});
  await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision'}).click();
  await ui(page.locator('.stamp')).toContainText('Denied');await ui(page.locator('.stamp')).toContainText('1 of 2 could not be decided');
  await signOutReact();
 });
 it('reports individual batch outcomes when another owner decides one reviewed member', async () => {
  const agent=await setupAgent(f),base='/mine/batch-'+key();
  const a=await submitWrite(agent.c,base+'-a',new Uint8Array([1]),'application/octet-stream',null,key());
  const b=await submitWrite(agent.c,base+'-b',new Uint8Array([2]),'application/octet-stream',null,key());
  const first=await submitDelete(agent.c,base+'-a',a.result_revision!,key());
  const second=await submitDelete(agent.c,base+'-b',b.result_revision!,key());
  await loginReact();
  for(const suffix of ['-a','-b'])await page.locator('#approval-list label').filter({hasText:base+suffix}).getByRole('checkbox').check();
  await ui(page.getByRole('button',{name:'Approve 2 selected',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Approve 2 selected',exact:true}).click();
  const stored=await f.db.prepare('SELECT digest FROM actions WHERE id=?').bind(first.id).first<any>();
  const competing=await f.runtime.dispatchFetch(origin+'/api/v1/owner/approvals/'+first.approval_id+'/decision',{method:'POST',headers:{authorization:'Bearer '+f.env.OWNER_TOKEN,'content-type':'application/json','idempotency-key':key()},body:JSON.stringify({digest:stored.digest,decision:'deny',reason:'Decided in another tab'})});
  expect(competing.status).toBe(200);
  await page.getByRole('alertdialog').getByRole('button',{name:'Confirm decision'}).click();
  await ui(page.locator('#decision-result')).toContainText('decision_conflict');await ui(page.locator('#decision-result')).toContainText('ready');
  expect((await f.db.prepare('SELECT status FROM actions WHERE id=?').bind(first.id).first<any>()).status).toBe('denied');
  await ui.poll(async()=> (await f.db.prepare('SELECT status FROM actions WHERE id=?').bind(second.id).first<any>()).status).toBe('succeeded');
  expect((await f.db.prepare('SELECT deleted_at FROM files WHERE path=?').bind(base+'-a').first<any>()).deleted_at).toBeNull();
  await signOutReact();
 });
 it('clears a review during sign-out and ignores its late response', async () => {
  const agent=await setupAgent(f),pending=await submitProxy(agent.c,{secret:agent.secret.name,url:'https://api.example.com/private',method:'POST',body_text:'PRIVATE_REVIEW_SENTINEL'},key());
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
  let received!:()=>void;const reached=new Promise<void>(resolve=>{received=resolve;});
  await page.route('**/owner/approvals/'+pending.approval_id,async route=>{const response=await route.fetch();received();await held;await route.fulfill({response});});
  await loginReact();await page.locator('#approval-list label').filter({hasText:pending.target!}).getByRole('checkbox').check();await reached;
  await signOutReact();release();await page.unrouteAll({behavior:'wait'});
  await ui(page.locator('#review-list')).toHaveCount(0);expect(await page.locator('body').innerText()).not.toContain('PRIVATE_REVIEW_SENTINEL');
  await loginReact();await ui(page.locator('#approval-list input:checked')).toHaveCount(0);await signOutReact();
 });
 it('polls at five seconds, backs off when idle, pauses when hidden, and shows stale data after failed refreshes',async()=>{
  await page.addInitScript(()=>{
   const original=window.fetch;(window as any).pollTimes=[];(window as any).overviewBusy=0;
   window.fetch=async(...args)=>{
    if(!String(args[0]).includes('/owner/overview?'))return original(...args);
    (window as any).pollTimes.push(Date.now());(window as any).overviewBusy++;
    try{return await original(...args);}finally{(window as any).overviewBusy--;}
   };
  });
  await page.clock.install();
  const initial=page.waitForResponse(response=>response.url().includes('/owner/overview?'));
  await loginReact();await ui(page.getByRole('button',{name:'Refresh now'})).toHaveAttribute('title',/^Last refreshed/);
  const snapshot=await(await initial).json();
  let calls=0,fail=false;
  // Use a real initial overview, then isolate cadence from local D1 latency.
  // Let the clock keep running so Query notifications can finish between steps.
  await page.route('**/owner/overview?**',async route=>{calls++;if(fail)await route.fulfill({status:503,json:{error:{message:'Service unavailable'},request_id:'test-refresh'}});else await route.fulfill({json:snapshot});});
  const settled=async()=>{await ui.poll(()=>page.evaluate(()=>(window as any).overviewBusy)).toBe(0);await ui(page.getByRole('button',{name:'Refresh now',exact:true})).toBeEnabled();};
  const advance=async(ms:number)=>{await page.clock.runFor(ms);await settled();};
  await advance(5000);await ui.poll(()=>calls).toBeGreaterThanOrEqual(1);
  for(let i=0;i<20;i++)await advance(5000);
  const times:number[]=await page.evaluate(()=>(window as any).pollTimes);
  const intervals=times.slice(1).map((time,i)=>time-times[i]);
  // Allow rendering time while keeping the two polling cadences distinct.
  expect(intervals.some(interval=>interval>=5000&&interval<6000)).toBe(true);
  expect(intervals.some(interval=>interval>=15000&&interval<16000)).toBe(true);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  const hidden=calls;await advance(30000);expect(calls).toBe(hidden);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await ui.poll(()=>calls).toBe(hidden+1);await settled();fail=true;
  await advance(15000);await advance(15000);await advance(1000);await ui(page.locator('#stale')).toBeVisible();
  await signOutReact();await page.unroute('**/owner/overview?**');
 });

});
