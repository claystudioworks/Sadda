/**
 * resourceKey.ts — one id-first, account-scoped key scheme (Batch 4).
 * `rl:<account>:<kind>:<id>` — every resource cache entry in the app
 * funnels through here, so the same datum can never live under two keys.
 * Entity identity itself reuses utils/identity (canonical ids).
 */
import type { ResourceKind } from './policy';

export function resourceKey(account: string | null | undefined, kind: ResourceKind, id: string): string {
  const a = (account || '').trim().toLowerCase() || 'local';
  return `rl:${a}:${kind}:${(id || '').trim().toLowerCase()}`;
}
