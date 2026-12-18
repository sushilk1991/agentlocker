// Run with npm run screenshots. Only an in-memory fixture is used, never a configured locker.
import { mkdir } from 'node:fs/promises';
import { chromium, expect, type Page } from '@playwright/test';
import { database } from '../tests/helpers';
import { createAgent, setAgentStatus } from '../src/agents';
import { share, type ShareChange } from '../src/access';
import { submitWrite } from '../src/file-actions';
import { bytes } from '../src/security';

const browserMatrix = [1280,390].flatMap(width=>(['light','dark'] as const).map(theme=>({width,theme})));
const dir='docs/screenshots/phase0';
const origin='http://127.0.0.1:18768';
const selected='/Launch notes.txt';
const demo=await database(true,true,undefined,origin);
const owner=demo.context();

async function seed() {
 await demo.db.prepare('UPDATE settings SET keys_enabled=0').run();
 const agents=[];
 for (const name of ['Codex','Research assistant','Release bot','Studio assistant']) {
  const agent=await createAgent(owner,name);
  if (name!=='Studio assistant') await setAgentStatus(owner,agent.id,'enabled');
  agents.push(agent);
 }
 const notes=[
  'Friday, 18 December','',
  'We’re ready for the first round of interviews. The new build is in the shared test folder.',
  '', 'Before the sessions', '',
  '1. Check the invite links on mobile.',
  '2. Record which files people open first.',
  '3. Save feedback in Research.',
  '', 'Next review · Monday at 10 am',
 ].join('\n');
 const documents=[
  ['/Design/Reader layout.md','Reader layout'],
  ['/Research/Interview guide.md','Interview guide'],
  ['/Weekly updates/Week 50.txt','Week 50'],
  ['/Decision log.md','Decisions'],
  [selected,notes],
  ['/Meeting agenda.txt','Agenda'],
  ['/Release checklist.md','Release checklist'],
  ['/Research plan.md','Research plan'],
  ['/Team handbook.txt','Handbook'],
 ];
 for (const [path,text] of documents) {
  await submitWrite(owner,path,bytes(text),path.endsWith('.md')?'text/markdown':'text/plain',null,crypto.randomUUID());
 }
 const changes:ShareChange[]=[
  {agentId:agents[0].id,level:'edit'}, {agentId:agents[1].id,level:'read'}, {agentId:agents[2].id,level:'blocked'},
 ];
 const first=await share(owner,{resource:selected,expectedVersion:1,changes},crypto.randomUUID());
 await share(owner,{resource:'/Decision log.md',expectedVersion:first.version,locked:true},crypto.randomUUID());
 // Keep dates stable across machines without changing the browser or authorization clock.
 await demo.db.prepare('UPDATE files SET modified_at=?').bind(Date.UTC(2026,11,18,9,30)).run();
 await demo.db.prepare('UPDATE settings SET updated_at=?').bind(Date.UTC(2026,11,18,9,30)).run();
}

async function capture(page:Page,screen:string) {
 await expect(page.locator('.skeleton')).toHaveCount(0);
 await expect(page.locator('input[type=password], #issued-token')).toHaveCount(0);
 await expect.poll(()=>page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
 const text=await page.locator('body').innerText();
 if (text.includes(demo.env.OWNER_TOKEN) || /al_[a-f0-9]{64}/.test(text)) throw new Error('Unsafe fixture');
 const count=await page.locator('[data-primary]:visible').count();
 if (count>1) throw new Error('Multiple primary actions');
 await page.mouse.move(0,0);
 await page.screenshot({path:dir+'/'+screen+'.png',animations:'disabled',fullPage:screen.startsWith('settings-')});
}

try {
 await mkdir(dir,{recursive:true});await seed();
 const browser=await chromium.launch({headless:true,args:['--disable-features=MacAppCodeSignClone']});
 try {
  for (const {width,theme} of browserMatrix) {
   const mobile=width===390;
   const page=await browser.newPage({viewport:{width,height:mobile?844:800},hasTouch:mobile,colorScheme:theme,reducedMotion:'reduce',locale:'en-US',timezoneId:'UTC'});
   const suffix=theme+'-'+width;
   await page.addInitScript(()=>{
    (globalThis as any).shifts=0;
    new PerformanceObserver(list=>{
     for (const entry of list.getEntries() as any) if (!entry.hadRecentInput) (globalThis as any).shifts+=entry.value;
    }).observe({type:'layout-shift',buffered:true});
   });
   await page.goto(origin+'/files');
   await page.getByLabel('Owner token',{exact:true}).fill(demo.env.OWNER_TOKEN);
   await page.getByRole('button',{name:'Sign in',exact:true}).click();
   const open=page.getByRole('button',{name:'Open '+selected,exact:true});
   await expect(open).toBeVisible();
   if (!mobile) {
    await open.click();
    await expect(page.locator('.plain-text')).toContainText('Before the sessions');
   }
   await capture(page,'files-'+suffix);
   await page.getByRole('button',{name:'Share '+selected,exact:true}).click();
   await expect(page.getByRole('switch',{name:'Lock file'})).toBeVisible();
   await capture(page,'share-'+suffix);
   await page.getByRole('button',{name:'Done',exact:true}).click();
   if (mobile) await page.getByRole('button',{name:'Open navigation'}).click();
   await page.getByRole('link',{name:'Settings',exact:true}).click();
   await expect(page.getByRole('switch',{name:'Keys (advanced)'})).toHaveAttribute('aria-checked','false');
   await capture(page,'settings-'+suffix);
   console.log(suffix,'layout shift',await page.evaluate(()=>(globalThis as any).shifts));
   await page.close();
  }
 } finally {await browser.close();}
} finally {await demo.runtime.dispose();}
