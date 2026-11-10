import bcrypt from 'bcryptjs';
import { randomBytes, randomInt } from 'node:crypto';
import type { AgentPins, IsoTime } from '../contracts.js';
import type { AgentRow } from '../db/agents.js';
import { getAgentRow } from '../db/agents.js';
import { parseJson, tx, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { normalisePhone } from '../lib/phone.js';
import { realNowMs } from '../lib/clock.js';

export const PIN_BCRYPT_ROUNDS = 10;
/** Wrong PINs in a row that lock the agent (spec §5). */
export const PIN_MAX_FAILS = 5;
export const PIN_LOCK_MS = 15 * 60_000;
/** Lockouts within LOCKOUT_WINDOW_MS that void the PIN until the admin issues a new one. */
export const PIN_LOCKOUTS_TO_VOID = 3;
const LOCKOUT_WINDOW_MS = 24 * 60 * 60_000;

/** A 4-digit PIN: crypto.randomInt(0, 10000), zero-padded. */
export function generatePin(draw: () => number = () => randomInt(0, 10_000)): string {
  return String(draw()).padStart(4, '0');
}

export function createAgentPins(deps: AppDeps): AgentPins {
  return {
    async issuePin(agentId) {
      const agent = getAgentRow(deps.db, agentId);
      if (!agent) return { ok: false, error: 'agent_not_found' };
      // A demo agent's number is made up: nothing is ever sent to it (LD-28).
      if (agent.demo) return { ok: false, error: 'agent_demo' };
      // Checked first so the PIN is never generated, let alone shown, without a way to deliver it.
      if (deps.waSender.status().status !== 'linked') return { ok: false, error: 'whatsapp_not_linked' };
      const pin = generatePin();
      const pinHash = await bcrypt.hash(pin, PIN_BCRYPT_ROUNDS);
      const sent = await deps.waSender.sendToNumber(agent.whatsapp, `Your Medical RevOps PIN is ${pin}. Log in at ${deps.env.PUBLIC_URL}`);
      if (!sent.ok) {
        // The old PIN stays valid: replacing it with one the agent never received would lock them out.
        deps.log.warn({ agent_id: agentId, error: sent.error }, 'pin send failed');
        return { ok: false, error: sent.error === 'not_linked' ? 'whatsapp_not_linked' : 'send_failed' };
      }
      tx(deps.db, (db) => {
        db.prepare(
          `UPDATE agents SET pin_hash = ?, pin_failed_count = 0, pin_locked_until = NULL, pin_lockouts_24h = '[]'
           WHERE id = ?`,
        ).run(pinHash, agentId);
        // "Send new PIN" is also the admin's way to cut off a suspected compromise: sign the agent out everywhere.
        db.prepare('DELETE FROM sessions WHERE agent_id = ?').run(agentId);
      });
      deps.log.info({ agent_id: agentId }, 'pin issued');
      return { ok: true };
    },
  };
}

export type PinCheck =
  | { ok: true; agent_id: number }
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'locked'; until: IsoTime }
  /** this attempt caused the 3rd lockout in 24 h; later attempts answer 'invalid' */
  | { ok: false; reason: 'voided' };

const INVALID: PinCheck = { ok: false, reason: 'invalid' };

// Unknown numbers, voided PINs and inactive agents still pay for one bcrypt comparison,
// so response time does not reveal which numbers belong to agents.
const dummyHash = bcrypt.hash(randomBytes(16).toString('hex'), PIN_BCRYPT_ROUNDS);

type PinState = Pick<AgentRow, 'id' | 'pin_hash' | 'pin_failed_count' | 'pin_locked_until' | 'pin_lockouts_24h' | 'active'>;
const PIN_STATE = 'SELECT id, pin_hash, pin_failed_count, pin_locked_until, pin_lockouts_24h, active FROM agents';

type PinReservation =
  | { kind: 'refused' }
  | { kind: 'locked'; until: IsoTime }
  | { kind: 'reserved'; agent: PinState; hash: string; ownLock: IsoTime | null };

/**
 * Reads the agent and counts this attempt before the slow comparison. It runs as one IMMEDIATE transaction, so a
 * second process counting at the same moment waits for this write and counts on top of it, instead of both reading
 * the same count and one write overwriting the other.
 */
function reservePin(db: Db, phone: string | null, at: Date): PinReservation {
  const agent = phone ? (db.prepare(`${PIN_STATE} WHERE whatsapp = ?`).get(phone) as PinState | undefined) : undefined;
  if (!agent || agent.active !== 1 || agent.pin_hash === null) return { kind: 'refused' };
  const atIso = at.toISOString();
  if (agent.pin_locked_until !== null && agent.pin_locked_until > atIso) {
    // During a lock nothing is checked and nothing counts toward another lock.
    return { kind: 'locked', until: agent.pin_locked_until };
  }
  const attempt = agent.pin_failed_count + 1;
  let ownLock: IsoTime | null = null;
  if (attempt >= PIN_MAX_FAILS) {
    // The 5th attempt locks before it is checked, so concurrent attempts cannot get a 6th check;
    // a right PIN lifts the lock below.
    ownLock = new Date(at.getTime() + PIN_LOCK_MS).toISOString();
    db.prepare('UPDATE agents SET pin_failed_count = 0, pin_locked_until = ? WHERE id = ?').run(ownLock, agent.id);
  } else {
    db.prepare('UPDATE agents SET pin_failed_count = ?, pin_locked_until = NULL WHERE id = ?').run(attempt, agent.id);
  }
  return { kind: 'reserved', agent, hash: agent.pin_hash, ownLock };
}

/**
 * Agent sign-in check with the lockout rules of spec §5. `now` is the clock seam for tests.
 * Status changes are not involved, so this writes the agents PIN columns directly.
 */
export async function verifyAgentPin(db: Db, whatsapp: string, pin: string, now: () => Date = () => new Date(realNowMs())): Promise<PinCheck> {
  const phone = normalisePhone(whatsapp);
  const at = now();
  const reserved = db.transaction(reservePin).immediate(db, phone, at);
  if (reserved.kind === 'refused') {
    await bcrypt.compare(pin, await dummyHash);
    return INVALID;
  }
  if (reserved.kind === 'locked') return { ok: false, reason: 'locked', until: reserved.until };
  const { agent, ownLock } = reserved;
  const atIso = at.toISOString();

  const match = await bcrypt.compare(pin, reserved.hash);

  return tx(db, (): PinCheck => {
    const cur = db.prepare(`${PIN_STATE} WHERE id = ?`).get(agent.id) as PinState | undefined;
    // A new PIN was issued, the PIN voided or the agent deactivated while this one was being checked.
    if (!cur || cur.pin_hash !== agent.pin_hash || cur.active !== 1) return INVALID;
    if (match) {
      if (ownLock === null && cur.pin_locked_until !== null && cur.pin_locked_until > atIso) {
        return { ok: false, reason: 'locked', until: cur.pin_locked_until };
      }
      db.prepare('UPDATE agents SET pin_failed_count = 0, pin_locked_until = NULL WHERE id = ?').run(agent.id);
      return { ok: true, agent_id: agent.id };
    }
    if (ownLock === null) return INVALID;

    const since = new Date(at.getTime() - LOCKOUT_WINDOW_MS).toISOString();
    const lockouts = parseJson<string[]>(cur.pin_lockouts_24h, []).filter((t) => t > since);
    lockouts.push(atIso);
    if (lockouts.length >= PIN_LOCKOUTS_TO_VOID) {
      db.prepare(
        'UPDATE agents SET pin_hash = NULL, pin_failed_count = 0, pin_locked_until = NULL, pin_lockouts_24h = ? WHERE id = ?',
      ).run(JSON.stringify(lockouts), agent.id);
      return { ok: false, reason: 'voided' };
    }
    db.prepare('UPDATE agents SET pin_lockouts_24h = ? WHERE id = ?').run(JSON.stringify(lockouts), agent.id);
    return { ok: false, reason: 'locked', until: ownLock };
  });
}
