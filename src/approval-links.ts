import { changedOne } from './file-transaction';
import { base64, bytes, canonical, sha, signingKey, unbase64 } from './security';
import { assert, Context, Env, NOW, statement } from './types';

// A link carries `<approval>.<action>.<expiry>.<nonce>.<signature>`. The owner
// receives a `review` link, which can only show the request. The page it opens
// holds one `approve` and one `deny` token. All three share a single-use nonce.
export type LinkAction = 'review' | 'approve' | 'deny';
export interface Link {approval: string; action: LinkAction; expires: number; nonce: string}
export const linkPath = '/review/';
const shape = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(review|approve|deny)\.(\d{13})\.([\w-]{43})\.([\w-]{43})$/;
const url64 = (data: Uint8Array) => base64(data).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const signed = (link: Link) => bytes(canonical(['approval-link',link.approval,link.action,link.expires,link.nonce]));

export async function signLink(env: Env, link: Link) {
 const signature = await crypto.subtle.sign('HMAC',await signingKey(env,'approval link v1'),signed(link));
 return [link.approval,link.action,link.expires,link.nonce,url64(new Uint8Array(signature))].join('.');
}
// Rejects a forged, altered or late token before anything reads the database.
export async function readLink(env: Env, token: string): Promise<Link> {
 const parts = shape.exec(token); assert(parts,'invalid_link',404);
 const link = {approval:parts[1],action:parts[2] as LinkAction,expires:Number(parts[3]),nonce:parts[4]};
 const signature = unbase64(parts[5].replaceAll('-','+').replaceAll('_','/')+'=');
 assert(url64(signature)===parts[5] && await crypto.subtle.verify('HMAC',await signingKey(env,'approval link v1'),signature,signed(link)),'invalid_link',404);
 assert(link.expires>Date.now(),'link_expired',410);
 return link;
}
/** Versions restart when a channel is removed and created again. The random nonce that sealed its details does not repeat. */
export interface ChannelState {kind: string; version: number; nonce: string}
/** The link nonce leaves this function only inside the returned link. */
export async function newLink(c: Context, approval: string, expires: number, channel: ChannelState) {
 const link: Link = {approval,action:'review',expires,nonce:url64(crypto.getRandomValues(new Uint8Array(32)))};
 return {url:c.env.PUBLIC_ORIGIN+linkPath+await signLink(c.env,link), statements:[
  statement(c,`INSERT INTO approval_links(nonce_hash,approval_id,channel,created_at,expires_at)
   SELECT ?,p.id,n.kind,${NOW},p.expires_at FROM approvals p JOIN notification_channels n ON n.kind=? AND n.version=? AND n.nonce=? AND n.enabled=1
   WHERE p.id=? AND p.expires_at=? AND p.state='pending'`,await sha(link.nonce),channel.kind,channel.version,channel.nonce,approval,expires),
  ...changedOne(c),
 ]};
}
export const revokeLinks = (c: Context, channel: string) =>
 statement(c,`UPDATE approval_links SET revoked_at=${NOW} WHERE channel=? AND used_at IS NULL AND revoked_at IS NULL`,channel);
export const consumeLink = (c: Context, link: Link, hash: string) => [
 statement(c,`UPDATE approval_links SET used_at=${NOW},used_action=? WHERE nonce_hash=? AND approval_id=? AND expires_at=? AND expires_at>${NOW} AND used_at IS NULL AND revoked_at IS NULL`,
  link.action,hash,link.approval,link.expires),
 ...changedOne(c),
];
