// The send gate's controls (spec §6.3, §6.12), admin only: the "Pause all outreach" kill switch, the batch caps as they
// stand (FD-44 edits them), the demo WhatsApp allowlist and the count of inbound it dropped (FD-22). Every change is
// audited by action and actor only: a phone number is never audit detail, never echoed in an error and never in a log
// line.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit, type AuditInput } from '../audit/index.js';
import { listDrops } from '../channels/drops.js';
import { PRACTICE_TIME_ZONE, type GateSettingsView } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { addToDemoAllowlist, listDemoAllowlist, removeFromDemoAllowlist } from '../gate/allowlist.js';
import { batchCaps, outreachPaused, setOutreachPaused } from '../gate/gate.js';
import { requireAdmin, sendError } from '../http.js';
import { now } from '../lib/clock.js';
import { anyPhone } from '../lib/phone.js';
import { addDays, localParts } from '../lib/time.js';

const allowlistBody = z.strictObject({
  phone: z
    .string()
    .max(40)
    .refine((v) => anyPhone(v) !== null, 'must be a phone number')
    .transform((v) => anyPhone(v) as string),
  label: z.string().trim().min(1).max(60),
});

/** Names the fields only: a phone number that was sent is never echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

/** The drops view covers today and the 13 practice days before it. */
const DROPS_DAYS = 14;

export function gateView(db: Db): GateSettingsView {
  return { outreach_paused: outreachPaused(db), batch_caps: batchCaps(db), allowlist: listDemoAllowlist(db) };
}

export async function gateRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const admin = { preHandler: requireAdmin };
  const audit = (actor: AuditInput['actor'], action: AuditInput['action']): void => recordAudit(db, { actor, action });

  app.get('/api/gate', admin, async () => gateView(db));

  for (const [path, paused] of [
    ['/api/gate/outreach/pause', true],
    ['/api/gate/outreach/resume', false],
  ] as const) {
    app.post(path, admin, async (req) =>
      write(db, () => {
        setOutreachPaused(db, paused);
        audit(auditActorOf(req.user), paused ? 'gate.outreach_pause' : 'gate.outreach_resume');
        return gateView(db);
      }),
    );
  }

  app.post('/api/gate/demo-allowlist', admin, async (req, reply) => {
    const body = allowlistBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const addedBy = req.user?.kind === 'staff' ? req.user.staff_id : null;
    const added = write(db, () => {
      if (addToDemoAllowlist(db, body.data, addedBy) === 'exists') return false;
      audit(auditActorOf(req.user), 'gate.allowlist_add');
      return true;
    });
    return added ? gateView(db) : sendError(reply, 409, 'already_listed');
  });

  // The phone is in this route's URL, and the request log carries the URL at info: the route logs at warn and above
  // only, so its request lines stay out and its failures (the error and its class, never the URL) still show.
  app.delete<{ Params: { phone: string } }>('/api/gate/demo-allowlist/:phone', { ...admin, logLevel: 'warn' }, async (req, reply) => {
    const phone = anyPhone(req.params.phone);
    const removed = phone !== null && write(db, () => {
      if (!removeFromDemoAllowlist(db, phone)) return false;
      audit(auditActorOf(req.user), 'gate.allowlist_remove');
      return true;
    });
    return removed ? gateView(db) : sendError(reply, 404, 'not_found');
  });

  // FD-22: what fictional-data mode dropped at the door, by practice day, channel and reason. Counts only: the drops
  // kept no number and no content.
  app.get('/api/gate/drops', admin, async () => {
    const today = localParts(now(), PRACTICE_TIME_ZONE).date;
    return { days: listDrops(db, addDays(today, -(DROPS_DAYS - 1))) };
  });
}
