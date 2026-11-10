// A send the gate reserved but whose provider never answered, because the process stopped in between, stays `reserved`
// for good, and its message `pending` with it: the inbox would show it as waiting forever. At boot nothing is in
// flight, so every reservation left is a send nobody can vouch for: it fails with `unavailable`, the code the gate
// already answers such a key with (gate.ts priorDecision). The row stays in send_log, so the day's cap stays taken
// (it fails closed) and a repeat of its client_ref sends nothing.

import { setDelivery } from '../conversations/core.js';
import type { Db } from '../db/core.js';

/**
 * Turns every `reserved` send_log row into `failed` with reason `unavailable`, and its message's delivery into `failed`,
 * in one transaction; answers how many it turned. Boot only: called while a send is still in flight in this process it
 * would fail that send too.
 */
export function reconcileReservedSends(db: Db): number {
  return db
    .transaction((): number => {
      const rows = db.prepare("SELECT id, message_id FROM send_log WHERE outcome = 'reserved' ORDER BY id").all() as {
        id: number;
        message_id: number | null;
      }[];
      const fail = db.prepare("UPDATE send_log SET outcome = 'failed', reason = 'unavailable' WHERE id = ? AND outcome = 'reserved'");
      let turned = 0;
      for (const row of rows) {
        turned += fail.run(row.id).changes;
        // False when the message is already past pending: nothing to move.
        if (row.message_id !== null) setDelivery(db, row.message_id, 'failed');
      }
      return turned;
    })
    .immediate();
}
