import { afterEach, describe, expect, it, vi } from 'vitest';
import { OwnerApi } from '../web/src/lib/api';
import { canonical, visibleText } from '../web/src/lib/review';
import { excerptStart } from '../web/src/lib/excerpt';
import { canonical as serverCanonical } from '../src/security';

afterEach(() => {vi.unstubAllGlobals();});
describe('owner browser client security', () => {
 it('keeps the same idempotency key and exact payload after a failed decision without replaying it', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({error:{message:'Unavailable'},request_id:'test-request'}, {status:503}))
   .mockResolvedValue(Response.json({results:[]}));
  vi.stubGlobal('fetch', fetcher);
  const api = new OwnerApi('disposable-test-token', () => {}), members = [{id:'approval',digest:'a'.repeat(64)}];
  await expect(api.decide(members,'approve','Reviewed')).rejects.toThrow('test-request');
  expect(fetcher).toHaveBeenCalledTimes(1);
  await api.decide(members,'approve','Reviewed');
  const first = fetcher.mock.calls[0][1], second = fetcher.mock.calls[1][1];
  expect(first.body === second.body).toBe(true);
  expect(first.headers['idempotency-key'] === second.headers['idempotency-key']).toBe(true);
  expect(first.redirect).toBe('error');expect(first.cache).toBe('no-store');api.dispose();
 });
 it('aborts all outstanding requests and refuses a response received after sign-out', async () => {
  let release!: (response: Response) => void;
  const fetcher=vi.fn().mockImplementation(()=>new Promise<Response>(resolve=>{release=resolve;}));vi.stubGlobal('fetch',fetcher);
  const api=new OwnerApi('disposable-test-token',()=>{}), request=api.session();
  api.dispose();expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  release(Response.json({setup_complete:true}));await expect(request).rejects.toMatchObject({name:'AbortError'});
 });
 it('ends the session on a non-JSON 401 and returns a useful typed error', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Unauthorized', {status:401})));
  const ended=vi.fn(), api=new OwnerApi('disposable-test-token', ended);
  await expect(api.session()).rejects.toMatchObject({name:'ApiError',status:401,message:'Request failed (401)'});
  expect(ended).toHaveBeenCalledOnce();api.dispose();
 });
 it('keeps the server error code and request ID for a failed owner request', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({error:{code:'version_conflict',message:'Reload and review again'},request_id:'test-conflict'}, {status:409})));
  const api=new OwnerApi('disposable-test-token',()=>{});
  await expect(api.session()).rejects.toMatchObject({name:'ApiError',status:409,code:'version_conflict',requestId:'test-conflict',message:'Reload and review again · Request test-conflict'});
  api.dispose();
 });
 it('uses the server canonical encoding without letting control and direction markers alter text', () => {
  const input={input:{headers:{z:'<script>text</script>',a:'\u001b\u202e'},bytes:42,options:[true,null,{},'😀'],omitted:undefined},config_version:1,agent_id:'agent',token_id:'task'};
  expect(canonical(input)).toBe(serverCanonical(input));
  expect(visibleText('\u001b\u202e\u2066\u0000')).toBe('\\u001b\\u202e\\u2066\\u0000');
 });
 it('shows invisible tag, selector and filler characters in a replacement diff', async () => {
  const {reviewDiff} = await import('../web/src/lib/review-diff');
  const encode = (text: string) => new TextEncoder().encode(text);
  // Unicode tag characters spell hidden ASCII ("run") that renders as nothing.
  for (const hidden of ['\u{E0072}\u{E0075}\u{E006E}', '\uFE0F', '\u00AD', '\u3164', '\u2064', '\u034F']) {
   const diff = reviewDiff(encode('notes\n'), encode('notes' + hidden + '\n'));
   expect(diff).toMatchObject({unchanged: false});
   const added = (diff as {added: string}).added;
   expect(added, JSON.stringify(hidden)).not.toContain(hidden);
   expect(added).toMatch(/\\u\{?[0-9a-f]{4,5}\}?/);
  }
  expect((reviewDiff(encode('a\n'), encode('\u{E0041}a\n')) as {added: string}).added).toContain('\\u{e0041}');
 });
});

describe('search excerpt trimming', () => {
 it('opens a trimmed snippet at a word boundary, never mid-word or inside a surrogate pair', () => {
  const text = 'Three teams asked for offline access during the launch interviews.', first = text.indexOf('launch');
  expect(text.slice(excerptStart(text, first))).toBe('access during the launch interviews.');
  expect(excerptStart('short launch', 6)).toBe(0);
  const spaceless = '🌱'.repeat(20) + 'launch', start = excerptStart(spaceless, spaceless.indexOf('launch'));
  expect(spaceless.slice(start)).not.toMatch(/^[\uDC00-\uDFFF]/);
  expect(start).toBeLessThanOrEqual(spaceless.indexOf('launch'));
 });
});

describe('owner file and key mutation retries', () => {
 it('starts a fresh restore only after a definitive failure', async () => {
  const api = new OwnerApi('disposable-test-token', () => {});
  for (const status of ['invalidated','failed','denied','expired','unknown','pending','ready','executing']) {
   const fetcher = vi.fn().mockResolvedValueOnce(Response.json({status})).mockResolvedValueOnce(Response.json({status:'succeeded'}));
   vi.stubGlobal('fetch', fetcher);
   await expect(api.restore('source','current')).rejects.toThrow(status);
   await api.restore('source','current');
   const [first, retry] = fetcher.mock.calls.map(([,init]) => init.headers['idempotency-key']);
   expect(retry === first, status).toBe(['unknown','pending','ready','executing'].includes(status));
  }
  api.dispose();
 });
 it('retains exact binary bytes, revision headers, and the retry key after an uncertain upload', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({id:'action',status:'unknown',request_id:'uncertain-send'}))
   .mockResolvedValue(Response.json({id:'action',status:'succeeded',result_revision:'new-revision'}));
  vi.stubGlobal('fetch', fetcher);
  const api = new OwnerApi('disposable-test-token', () => {}), bytes = new Uint8Array([0,255,128,1]);
  await expect(api.upload('/work/binary',bytes,'application/octet-stream','reviewed-revision','a'.repeat(64))).rejects.toThrow('unknown');
  expect(fetcher).toHaveBeenCalledTimes(1);
  await api.upload('/work/binary',bytes,'application/octet-stream','reviewed-revision','a'.repeat(64));
  const first = fetcher.mock.calls[0][1], second = fetcher.mock.calls[1][1];
  expect(first.body).toEqual(bytes); expect(second.body).toEqual(bytes); expect(first.headers['if-match']).toBe('"reviewed-revision"');
  expect(first.headers['x-confirm-content-sha256']).toBe('a'.repeat(64)); expect(first.headers['idempotency-key']).toBe(second.headers['idempotency-key']); api.dispose();
 });
 it('keeps only hashed retry signatures for failed key saves', async () => {
  const fetcher = vi.fn().mockImplementation(async () => Response.json({error:{message:'Unavailable'}}, {status:503})); vi.stubGlobal('fetch', fetcher);
  const api = new OwnerApi('disposable-test-token', () => {}), value = 'disposable-provider-canary';
  const input = {name:'provider',value,hosts:['api.example.com'],injection_header:'authorization',scheme:'bearer' as const,enabled:true};
  await expect(api.saveKey(input)).rejects.toThrow('Unavailable');
  // This in-memory retry map must not retain the provider value as a map key.
  const signatures = [...(api as unknown as {mutationKeys: Map<string,string>}).mutationKeys.keys()];
  expect(signatures).toHaveLength(1); expect(signatures[0]).toMatch(/^[a-f0-9]{64}$/); expect(signatures[0]).not.toContain(value);
  await expect(api.saveKey(input)).rejects.toThrow('Unavailable'); expect(fetcher.mock.calls[0][1].headers['idempotency-key']).toBe(fetcher.mock.calls[1][1].headers['idempotency-key']); api.dispose();
 });
 it('refuses a completed download if sign-out happened while its bytes were loading', async () => {
  let release!: (blob: Blob) => void;
  const blob = new Promise<Blob>(resolve => {release = resolve;});
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok:true,blob:()=>blob}));
  const api = new OwnerApi('disposable-test-token', () => {}), request = api.fileDownload('/work/private');
  await new Promise(resolve => setTimeout(resolve, 0)); api.dispose(); release(new Blob(['disposable-private-file']));
  await expect(request).rejects.toMatchObject({name:'AbortError'});
 });
});
