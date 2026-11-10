// Staff passwords (spec §11.1 "Sign-in"): an admin issues a temporary password, shown once; the member replaces it on
// first sign-in. There is no email reset: an admin re-issues. Lockouts mirror the PIN rules in pins.ts and run on real
// time, so a demo-time jump never opens a locked account.

import bcrypt from 'bcryptjs';
import { randomBytes, randomInt } from 'node:crypto';
import type { IsoTime } from '../contracts.js';
import type { AgentRow } from '../db/agents.js';
import { parseJson, tx, type Db } from '../db/core.js';
import * as clock from '../lib/clock.js';

export const PASSWORD_BCRYPT_ROUNDS = 12;
export const PASSWORD_MIN_LENGTH = 12;
/** bcrypt reads only the first 72 bytes of a password; a longer one would be checked on its first 72 bytes alone. */
export const PASSWORD_MAX_BYTES = 72;
export const TEMPORARY_PASSWORD_LENGTH = 16;
/** No 0/O/o, 1/l/I/i: an admin may read the password out to the member. */
export const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
/** Wrong passwords in a row that lock the member. */
export const PASSWORD_MAX_FAILS = 5;
export const PASSWORD_LOCK_MS = 15 * 60_000;
/** Lockouts within LOCKOUT_WINDOW_MS that void the password until an admin issues a new one. */
export const PASSWORD_LOCKOUTS_TO_VOID = 3;
const LOCKOUT_WINDOW_MS = 24 * 60 * 60_000;
/** A local part shorter than this is too common a string to refuse in a password. */
const EMAIL_LOCAL_MIN = 4;

export function generateTemporaryPassword(): string {
  let pw = '';
  for (let i = 0; i < TEMPORARY_PASSWORD_LENGTH; i++) pw += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return pw;
}

export function checkNewPassword(
  pw: string,
  ctx: { email: string; temporary: string | null },
): 'ok' | 'too_short' | 'too_long' | 'same_as_temporary' | 'contains_email' {
  if ([...pw].length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (Buffer.byteLength(pw, 'utf8') > PASSWORD_MAX_BYTES) return 'too_long';
  if (ctx.temporary !== null && pw === ctx.temporary) return 'same_as_temporary';
  const at = ctx.email.lastIndexOf('@');
  const local = (at >= 0 ? ctx.email.slice(0, at) : ctx.email).trim().toLowerCase();
  if (local.length >= EMAIL_LOCAL_MIN && pw.toLowerCase().includes(local)) return 'contains_email';
  return 'ok';
}

export function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, PASSWORD_BCRYPT_ROUNDS);
}

export type PasswordCheck =
  | { ok: true; staffId: number; mustChange: boolean }
  | { ok: false; reason: 'bad_credentials' | 'locked' | 'void' | 'inactive'; until?: IsoTime };

const BAD: PasswordCheck = { ok: false, reason: 'bad_credentials' };

// Unknown emails, members without a password, void passwords and inactive members still pay for one bcrypt comparison
// at the real cost, so response time does not reveal which emails belong to staff.
const dummyHash = bcrypt.hash(randomBytes(16).toString('hex'), PASSWORD_BCRYPT_ROUNDS);

type PasswordState = Pick<
  AgentRow,
  'id' | 'active' | 'password_hash' | 'password_must_change' | 'password_failed_count' | 'password_locked_until' | 'password_lockouts'
>;
const PASSWORD_STATE =
  'SELECT id, active, password_hash, password_must_change, password_failed_count, password_locked_until, password_lockouts FROM agents';

/** A void password: cleared by the third lockout in a day, which stays on record until an admin issues a new one. */
function isVoid(state: PasswordState): boolean {
  return state.password_hash === null && parseJson<string[]>(state.password_lockouts, []).length >= PASSWORD_LOCKOUTS_TO_VOID;
}

/** The member a typed email belongs to, in any case; null when none. */
export function staffIdByEmail(db: Db, email: string): number | null {
  const id = db.prepare('SELECT id FROM agents WHERE lower(email) = lower(?)').pluck().get(email.trim()) as number | undefined;
  return id ?? null;
}

type Reservation =
  /** No member, no password or an inactive one: nothing to count, but a dummy comparison is still paid. */
  | { kind: 'refused'; member: PasswordState | undefined }
  | { kind: 'locked'; until: IsoTime }
  | { kind: 'reserved'; member: PasswordState; hash: string; at: number; ownLock: IsoTime | null };

/**
 * Reads the member and counts this attempt before the slow comparison. It runs as one IMMEDIATE transaction, so a
 * second process counting at the same moment waits for this write and counts on top of it, instead of both reading
 * the same count and one write overwriting the other.
 */
function reserveAttempt(db: Db, find: () => PasswordState | undefined): Reservation {
  const member = find();
  if (!member || member.password_hash === null || member.active !== 1) return { kind: 'refused', member };
  const at = clock.realNowMs();
  const atIso = new Date(at).toISOString();
  if (member.password_locked_until !== null && member.password_locked_until > atIso) {
    // During a lock nothing is checked and nothing counts toward another lock.
    return { kind: 'locked', until: member.password_locked_until };
  }
  const attempt = member.password_failed_count + 1;
  let ownLock: IsoTime | null = null;
  if (attempt >= PASSWORD_MAX_FAILS) {
    // The 5th attempt locks before it is checked, so concurrent attempts cannot get a 6th check; a right password
    // lifts the lock below.
    ownLock = new Date(at + PASSWORD_LOCK_MS).toISOString();
    db.prepare('UPDATE agents SET password_failed_count = 0, password_locked_until = ? WHERE id = ?').run(ownLock, member.id);
  } else {
    db.prepare('UPDATE agents SET password_failed_count = ?, password_locked_until = NULL WHERE id = ?').run(attempt, member.id);
  }
  return { kind: 'reserved', member, hash: member.password_hash, at, ownLock };
}

/**
 * The one password check behind sign-in and the change route: 5 wrong passwords in a row lock the member for 15
 * minutes; the third lockout within 24 hours voids the password. Real time throughout.
 */
async function checkPassword(db: Db, pw: string, find: () => PasswordState | undefined): Promise<PasswordCheck> {
  const reserved = db.transaction(reserveAttempt).immediate(db, find);
  if (reserved.kind === 'refused') {
    await bcrypt.compare(pw, await dummyHash);
    const member = reserved.member;
    if (!member) return BAD;
    if (member.active !== 1) return { ok: false, reason: 'inactive' };
    return isVoid(member) ? { ok: false, reason: 'void' } : BAD;
  }
  if (reserved.kind === 'locked') return { ok: false, reason: 'locked', until: reserved.until };
  const { member, at, ownLock } = reserved;
  const atIso = new Date(at).toISOString();

  const match = await bcrypt.compare(pw, reserved.hash);

  return tx(db, (): PasswordCheck => {
    const cur = db.prepare(`${PASSWORD_STATE} WHERE id = ?`).get(member.id) as PasswordState | undefined;
    // A new password was issued or set, the password voided, or the member deactivated while this one was checked.
    if (!cur || cur.password_hash !== member.password_hash || cur.active !== 1) return BAD;
    if (match) {
      if (ownLock === null && cur.password_locked_until !== null && cur.password_locked_until > atIso) {
        return { ok: false, reason: 'locked', until: cur.password_locked_until };
      }
      db.prepare('UPDATE agents SET password_failed_count = 0, password_locked_until = NULL WHERE id = ?').run(member.id);
      return { ok: true, staffId: member.id, mustChange: cur.password_must_change === 1 };
    }
    if (ownLock === null) return BAD;

    const since = new Date(at - LOCKOUT_WINDOW_MS).toISOString();
    const lockouts = parseJson<string[]>(cur.password_lockouts, []).filter((t) => t > since);
    lockouts.push(atIso);
    if (lockouts.length >= PASSWORD_LOCKOUTS_TO_VOID) {
      db.prepare(
        `UPDATE agents SET password_hash = NULL, password_failed_count = 0, password_locked_until = NULL, password_lockouts = ?
         WHERE id = ?`,
      ).run(JSON.stringify(lockouts), member.id);
      return { ok: false, reason: 'void' };
    }
    db.prepare('UPDATE agents SET password_lockouts = ? WHERE id = ?').run(JSON.stringify(lockouts), member.id);
    return { ok: false, reason: 'locked', until: ownLock };
  });
}

/**
 * Staff sign-in check (checkPassword's lockout rules). An unknown email answers exactly as a wrong password does.
 */
export async function verifyStaffPassword(db: Db, email: string, pw: string): Promise<PasswordCheck> {
  return checkPassword(db, pw, () => db.prepare(`${PASSWORD_STATE} WHERE lower(email) = lower(?)`).get(email.trim()) as PasswordState | undefined);
}

/**
 * The signed-in member's current password, checked by the change route. A wrong one counts toward the same lock and
 * void as a wrong sign-in, so a stolen session cannot guess at the member's password unboundedly.
 */
export async function verifyCurrentPassword(db: Db, staffId: number, pw: string): Promise<PasswordCheck> {
  return checkPassword(db, pw, () => db.prepare(`${PASSWORD_STATE} WHERE id = ?`).get(staffId) as PasswordState | undefined);
}
