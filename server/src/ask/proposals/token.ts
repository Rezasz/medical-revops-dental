// The proposal token (plan FD-60), pure: `p1.<id>.<expires_ms>.<base64url HMAC-SHA256>` over
// "id|user_key|kind|args_hash|expires_ms", keyed by HKDF of the settings key (info `ask-proposal`, as FD-29's slotKey).
// It binds one proposal to its maker, its kind, its exact arguments and ten minutes of real time. The approve route
// checks it against the stored row's values, so nothing a request carries can change what runs. It goes only to its
// maker in the ask's answer: never into a list, a log line or an audit row.

import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { ProposalKind } from '../../contracts.js';

export interface TokenFields {
  id: number;
  user_key: string;
  kind: ProposalKind;
  args_hash: string;
  expires_ms: number;
}

/** HKDF-SHA256 of the settings key with info `ask-proposal`: 32 bytes used for nothing else. */
export function proposalKey(settingsKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', settingsKey, Buffer.alloc(0), 'ask-proposal', 32));
}

/** JSON with every object's keys sorted, so equal arguments are always the same bytes. */
export function canonicalArgs(value: unknown): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sorted((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(sorted(value));
}

/** sha256 (hex) of the canonical JSON of the arguments. */
export const argsHash = (args: unknown): string => createHash('sha256').update(canonicalArgs(args)).digest('hex');

export function signProposal(key: Buffer, p: TokenFields): string {
  const mac = createHmac('sha256', key).update(`${p.id}|${p.user_key}|${p.kind}|${p.args_hash}|${p.expires_ms}`).digest('base64url');
  return `p1.${p.id}.${p.expires_ms}.${mac}`;
}

/**
 * Whether `token` is the one signed for exactly these values. The whole token is compared with the one these values
 * sign, in constant time on equal lengths: a token of another length or shape, or not a string, is false and never throws.
 */
export function verifyProposal(key: Buffer, token: string, p: TokenFields): boolean {
  if (typeof token !== 'string') return false;
  const want = Buffer.from(signProposal(key, p), 'utf8');
  const given = Buffer.from(token, 'utf8');
  if (given.length !== want.length) return false;
  return timingSafeEqual(given, want);
}
