// In-memory Miniflare only. Never point screenshot jobs at an existing locker.
import { mkdir } from 'node:fs/promises';
import { chromium, expect, type Page } from '@playwright/test';
import { bearer, database } from '../tests/helpers';
import { authenticate } from '../src/auth';
import { createAgent, issueToken, setAgentStatus } from '../src/agents';
import { share } from '../src/access';
import { submitWrite } from '../src/file-actions';
import { bytes } from '../src/security';

const browserMatrix=([ 'light','dark' ] as const).flatMap(theme=>[1280,390].map(width=>({width,theme})));
const origin='http://127.0.0.1:8933',dir='docs/screenshots/phase1-search';
const demo=await database(true,true,undefined,origin),owner=demo.context(),key=()=>crypto.randomUUID();
// Leave a full day between the original writes and the recent sample events.
const day=86400000, now=(Math.floor(Date.now()/day)+2)*day+13*3600000;
async function seed() {
 await demo.db.prepare('UPDATE settings SET keys_enabled=0').run();
 const people=[];
 for(const name of ['Codex','Research assistant','Release bot','Studio assistant']) {
  const agent=await createAgent(owner,name);
  if(name!=='Studio assistant')await setAgentStatus(owner,agent.id,'enabled');
  people.push(agent);
 }
 const agent=people[0], token=await issueToken(owner,agent.id,'Release planning');
 const codex=demo.context(await authenticate(owner,bearer(token.token,origin+'/api/v1/files'),false));
 let version=1;
 for(const [resource,level] of [['/Projects/','edit'],['/Projects/Finance/','blocked'],['/Research/','read']] as const) {
  const result=await share(owner,{resource,expectedVersion:version,changes:[{agentId:agent.id,level}]},key());
  version=result.version;
 }
 const original=await submitWrite(owner,'/Projects/Checklist.md',bytes('Test mobile sign-in.'),'text/markdown',null,key());
 for(const [path,text] of [
  ['/Projects/Launch plan.md','Meet in the studio on Monday for the launch rehearsal.'],
  ['/Projects/Checklist.md','Confirm mobile sign-in and file sharing before launch.'],
  ['/Research/Interviews.md','Three teams asked for offline access during the launch interviews.'],
  ['/Weekly notes.md','The launch window moved to Friday morning.'],
  ['/Research/Field notes.md','Record the first task each participant completes.'],
 ])await submitWrite(path.startsWith('/Projects/')?codex:owner,path,bytes(text),'text/markdown',path.endsWith('Checklist.md')?original.result_revision:null,key());
 // Additional synthetic events give the gallery a reproducible day boundary.
 const history:[number,number,string,string,string][]=[
  [1870,0,'files.list','/Projects/','listed'],
  [1810,1,'files.list','/Research/','listed'],
  [1730,2,'file.read','/Releases/Notes.md','read'],
  [1670,0,'files.search','/Projects/','listed'],
  [1520,1,'file.read','/Research/Interviews.md','read'],
  [1500,2,'files.list','/Projects/','listed'],
  [120,0,'file.read','/Research/Field notes.md','read'],
  [110,2,'file.write','/Releases/Changelog.md','created'],
  [82,1,'files.search','/Research/','listed'],
  [50,0,'files.search','/Projects/','listed'],
  [35,1,'file.read','/Research/Interviews.md','read'],
  [33,1,'file.read','/Research/Field notes.md','read'],
  [21,0,'file.read','/Projects/Finance/Budget.csv','access_denied'],
  [14,2,'files.list','/Releases/','listed'],
  [7,1,'file.write','/Research/Findings.md','created'],
  [2,0,'file.read','/Projects/Launch plan.md','read'],
 ];
 for(const [minutes,i,operation,target,kind] of history) {
  const actor=people[i],denied=kind==='access_denied',result=operation==='file.write'?'written':kind;
  const metadata=denied?{denied_by:'blocked'}:result==='written'?{previous_revision:null}:{};
  await demo.db.prepare(`INSERT INTO audit_events(timestamp,request_id,actor_kind,agent_id,actor_name,operation,target,decision,result,reason_code,metadata)
   VALUES(?,?,'agent',?,?,?,?,?,?,?,?)`).bind(now-minutes*60000,key(),actor.id,actor.name,operation,target,denied?'deny':'allow',result,result,JSON.stringify(metadata)).run();
 }
 return agent.id;
}
async function capture(page:Page,name:string) {
 await expect(page.locator('.skeleton, input[type=password], #issued-token')).toHaveCount(0);
 await expect.poll(()=>page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
 const text=await page.locator('body').innerText();
 if(text.includes(demo.env.OWNER_TOKEN)||/al_[a-f0-9]{64}/.test(text))throw new Error('Unsafe fixture');
 expect(await page.locator('[data-primary]:visible').count()).toBeLessThanOrEqual(1);
 await page.mouse.move(0,0);
 await page.screenshot({path:dir+'/'+name+'.png',animations:'disabled'});
 const cls=await page.evaluate(()=>(globalThis as any).shifts);
 console.log(name,'CLS',cls);
 expect(cls).toBe(0);
}
try {
 await mkdir(dir,{recursive:true});
 const id=await seed();
 const browser=await chromium.launch({headless:true,args:['--disable-features=MacAppCodeSignClone']});
 try {
  for(const {width,theme} of browserMatrix) {
   const mobile=width===390,suffix='-'+width+'-'+theme;
   const page=await browser.newPage({viewport:{width,height:mobile?844:864},hasTouch:mobile,colorScheme:theme,reducedMotion:'reduce',locale:'en-US',timezoneId:'UTC'});
   page.on('console',entry=>{if(entry.text().startsWith('Shifted'))console.log(entry.text());});
   await page.clock.setFixedTime(new Date(now));
   await page.addInitScript(()=>{
    (globalThis as any).shifts=0;
    new PerformanceObserver(list=>{
     for(const e of list.getEntries() as any)if(!e.hadRecentInput){
      (globalThis as any).shifts+=e.value;
      console.log('Shifted',e.value,JSON.stringify(e.sources.map((s:any)=>[s.node?.tagName,s.node?.className,s.previousRect,s.currentRect])));
     }
    }).observe({type:'layout-shift',buffered:true});
   });
   async function login(route:string) {
    await page.goto(origin+route);
    await page.getByLabel('Owner token',{exact:true}).fill(demo.env.OWNER_TOKEN);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
   }
   await login('/activity');
   await expect(page.locator('.activity-row.is-denied')).toBeVisible();
   await capture(page,'activity'+suffix);
   await login('/agents/'+id);
   await expect(page.locator('.agent-profile .activity-row').first()).toBeVisible();
   await expect(page.getByRole('button',{name:'Disable agent'})).toBeInViewport();
   await capture(page,'agent'+suffix);
   await login('/files');
   await expect(page.locator('#file-list .file-row').first()).toBeVisible();
   await page.keyboard.press('Meta+k');
   await page.getByRole('combobox',{name:'Search locker'}).fill('launch');
   await expect(page.locator('#search-results [role=option]')).toHaveCount(4);
   await expect(page.locator('#search-results mark').first()).toBeVisible();
   await capture(page,'cmd-k'+suffix);
   await page.close();
  }
 } finally {await browser.close();}
} finally {await demo.runtime.dispose();}
