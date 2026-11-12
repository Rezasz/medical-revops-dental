import type { Db } from '../db/core.js';
import { EXCEPTION_LABEL_CHECK } from './labels.js';

/**
 * The check keys of the patient's open exception items: one read over exception_checks_patient. An item is open by
 * exceptions/live.ts' rule, an operations conversation that is not resolved; a row with no conversation is none.
 */
export function openCheckKeys(db: Db, patientId: string): string[] {
  const keys = Object.values(EXCEPTION_LABEL_CHECK);
  return db
    .prepare(
      `SELECT DISTINCT e.check_key FROM exception_checks e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.patient_id = ? AND e.check_key IN (${keys.map(() => '?').join(', ')}) AND c.kind = 'operations' AND c.status != 'resolved'`,
    )
    .pluck()
    .all(patientId, ...keys) as string[];
}
