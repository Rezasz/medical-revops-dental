// The balance_aging audience (spec §6.5 "Balance reminders", FD-50): active patients whose mirrored balance is old
// enough and big enough to chase, oldest first. Read from the CRM mirror in practice dates (never the server's date).
// One balance is one episode (audience_ref `balance`); the engine frees it when the run ends paid, so a later balance
// is a new run. The pay link each reminder carries is made per send by the practice system and is never stored or logged.

import { z } from 'zod';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import { localParts, zonedInstant } from '../../lib/time.js';
import type { AudienceDef, AudienceMember } from '../types.js';

/** The aging buckets of a balance, youngest first (the mirror's columns). */
export const BUCKETS = ['d0_30', 'd31_60', 'd61_90', 'd90_plus'] as const;

/** The audience is read at most this wide; the engine enrols 200 a tick anyway (types.ts `members`). */
const MEMBERS_MAX = 5000;
/** A pay link is asked for within this long, and sooner if the tick is cut off. */
const LINK_TIMEOUT_MS = 5000;
const LINK_MAX = 200;

const paramsSchema = z.strictObject({
  min_bucket: z.enum(BUCKETS).default('d31_60'),
  min_dollars: z.number().int().min(0).max(10_000).default(25),
});

interface MemberRow {
  id: string;
  first_name: string | null;
  preferred_language: string | null;
  rank: number;
}

/** What failed, by a fixed word only: the message never holds a link, a patient or anything the PMS said. */
class PayLinkError extends Error {
  override name = 'PayLinkError';
  constructor(reason: string) {
    super(`pay link: ${reason}`);
  }
}

export const balanceAging: AudienceDef = {
  key: 'balance_aging',
  kind: 'balance',
  label: 'Balance aging',
  description: 'Active patients with a balance that has been open for a while.',
  subject: 'patient',
  anchor: 'date',
  goal: 'paid',
  reply_scenario: 'balance_reply',
  fields: ['pay_link'],
  params: [
    {
      name: 'min_bucket',
      label: 'Oldest part of the balance at least',
      type: 'enum',
      options: [
        { value: 'd0_30', label: 'Any age' },
        { value: 'd31_60', label: '31+ days' },
        { value: 'd61_90', label: '61+ days' },
        { value: 'd90_plus', label: '90+ days' },
      ],
      default: 'd31_60',
    },
    { name: 'min_dollars', label: 'Balance at least ($)', type: 'int', min: 0, max: 10_000, default: 25 },
  ],
  parse: (raw) => paramsSchema.parse(raw),

  members(db: Db, params, now): AudienceMember[] {
    const p = paramsSchema.parse(params);
    // The mirror is in cents; the staff setting is in dollars and never leaves this function.
    const rows = db
      .prepare(
        `SELECT pt.id, pt.first_name, pt.preferred_language,
                CASE WHEN b.d90_plus > 0 THEN 0 WHEN b.d61_90 > 0 THEN 1 ELSE 2 END AS rank
           FROM crm_balances b JOIN crm_patients pt ON pt.id = b.patient_id
          WHERE pt.status = 'active' AND b.total_cents >= :min_cents
            AND ((:from <= 0 AND b.d0_30 > 0) OR (:from <= 1 AND b.d31_60 > 0) OR (:from <= 2 AND b.d61_90 > 0) OR b.d90_plus > 0)
          ORDER BY rank, pt.id LIMIT :limit`,
      )
      .all({ min_cents: p.min_dollars * 100, from: BUCKETS.indexOf(p.min_bucket), limit: MEMBERS_MAX }) as MemberRow[];
    const today = localParts(now, PRACTICE_TIME_ZONE).date;
    return rows.map((r) => ({
      subject_id: r.id,
      patient_id: r.id,
      conversation_id: null,
      audience_ref: 'balance',
      anchor: today,
      rank: r.rank,
      first_name: r.first_name,
      language: r.preferred_language,
    }));
  },

  stillMatches(db, _params, run) {
    // Anything still owed keeps the run, a part payment included; the size and age that enrolled it are not asked again.
    const row = db
      .prepare(
        `SELECT 1 FROM crm_balances b JOIN crm_patients pt ON pt.id = b.patient_id
          WHERE b.patient_id = :patient AND b.total_cents > 0 AND pt.status = 'active'`,
      )
      .get({ patient: run.subject_id });
    return row !== undefined;
  },

  goalMet(db, run, now) {
    // Paid: Dentrix no longer lists a balance for the patient, or lists it at zero.
    const row = db.prepare('SELECT as_of, total_cents FROM crm_balances WHERE patient_id = :patient').get({ patient: run.subject_id }) as
      | { as_of: string; total_cents: number }
      | undefined;
    if (!row) return { ref: 'balance', at: now.toISOString() };
    if (row.total_cents > 0) return null;
    // as_of is a practice date; the goal is stamped with its first instant, in the form the engine compares.
    return { ref: 'balance', at: zonedInstant(row.as_of, '00:00', PRACTICE_TIME_ZONE).toISOString() };
  },

  async fieldValues(deps, run, signal) {
    const pms = deps.connectors.forRole('pms');
    if (!pms) throw new PayLinkError('no pms connector');
    if (run.patient_id === null) throw new PayLinkError('no patient');
    // A retry of the same step gets the same link back from the PMS; the next step, after a send, a new one.
    const key = `paylink:${run.id}:${run.last_sent_at ?? 'start'}`;
    const signals = AbortSignal.any([signal, AbortSignal.timeout(LINK_TIMEOUT_MS)]);
    const answer = await pms.call('create_payment_link', { patient_id: run.patient_id, idempotency_key: key }, signals).catch(() => {
      // Whatever the client threw may quote the link or the patient; the engine needs only that the send failed.
      throw new PayLinkError('call failed');
    });
    if (!answer.ok) throw new PayLinkError(answer.code);
    const url = answer.value.link.url;
    // Whatever the contract let through, only a plain web link goes into a patient's message.
    if (!/^https?:\/\//i.test(url) || url.length > LINK_MAX || /\s/.test(url)) throw new PayLinkError('bad link');
    return { pay_link: url };
  },

  unavailableFields: (deps) => (deps.connectors.forRole('pms') === null ? ['pay_link'] : []),
};
