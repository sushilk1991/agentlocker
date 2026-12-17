import type { Bits, DeniedBy, Permission } from '../src/access';

export const seed = Number(process.env.ACCESS_SEED ?? 0xdec2026);
if (!Number.isSafeInteger(seed)) throw new Error('ACCESS_SEED must be an integer');
export const permissions = ['read', 'write', 'delete'] as const;

export function mulberry32(state: number) {
 return () => {
  let t = state = (state + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ t >>> 15, t | 1);
  t ^= t + Math.imul(t ^ t >>> 7, t | 61);
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
 };
}

export type Rule =
 | {agentId: string | null; resource: string; effect: 'deny'}
 | ({agentId: string; resource: string; effect: 'allow'; expiresAt: number | null} & Bits);
export interface World {
 now: number;
 agents: {id: string; status: 'enabled' | 'disabled'}[];
 tokens: {id: string; agentId: string; revoked: boolean; expiresAt: number}[];
 rules: Rule[];
}

const covers = (resource: string, target: string) =>
 resource.endsWith('/') ? target.startsWith(resource) : resource === target;

// The set predicate is evaluated for an already authenticated principal.
export function referencePermission(w: World, agentId: string, target: string, perm: Permission, list = false) {
 const hit = w.rules.filter(r => covers(r.resource, target));
 if (hit.some(r => r.effect === 'deny' && r.agentId === null)) return 'locked';
 if (hit.some(r => r.effect === 'deny' && r.agentId === agentId)) return 'blocked';
 return w.rules.some(r => r.effect === 'allow' && r.agentId === agentId && r[perm]
  && (r.expiresAt === null || r.expiresAt > w.now)
  && (covers(r.resource, target) || (list && r.resource.startsWith(target)))) ? 'allow' : 'no_grant';
}

export function referenceDecide(w: World, agentId: string, tokenId: string, target: string, perm: Permission, list = false): 'allow' | DeniedBy {
 const token = w.tokens.find(t => t.id === tokenId && t.agentId === agentId);
 if (!token || token.revoked || token.expiresAt <= w.now) return 'credential_revoked';
 if (w.agents.find(a => a.id === agentId)?.status !== 'enabled') return 'agent_disabled';
 return referencePermission(w, agentId, target, perm, list);
}
