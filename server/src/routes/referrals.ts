// The referrals API (FD-56, spec §6.5 pattern 3): any signed-in user starts and reads a patient's referrals; the item the
// start opens is worked through the exceptions routes. Bodies are strict and an `invalid` answer names fields, never a value.
// Logs, error bodies and audit details carry ids and codes only: no name, no reason, no specialist's number.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getCrmPatient } from '../crm/read.js';
import type { AppDeps } from '../deps.js';
import { ReferralPatientNotFound, referralsFor, startReferral } from '../exceptions/referrals.js';
import { actorOf } from '../exceptions/run.js';
import { requireUser, sendError } from '../http.js';
import { ReferralUrgency, Specialty } from '../integrations/contracts/referral.js';

const patientId = z.string().min(1).max(64);
const listQuery = z.strictObject({ patient_id: patientId });
const startBody = z.strictObject({
  patient_id: patientId,
  specialty: Specialty,
  urgency: ReferralUrgency,
  reason: z.string().trim().min(10).max(1000).optional(),
});

const names = (error: z.ZodError): string => [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))].join(', ');

export async function referralRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const reader = { preHandler: requireUser };

  app.get('/api/referrals', reader, async (req, reply) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) return sendError(reply, 400, 'invalid_request', `invalid: ${names(q.error)}`);
    if (!getCrmPatient(deps.db, q.data.patient_id)) return sendError(reply, 404, 'not_found');
    return { referrals: referralsFor(deps.db, q.data.patient_id) };
  });

  app.post('/api/referrals', reader, async (req, reply) => {
    const body = startBody.safeParse(req.body ?? {});
    if (!body.success) return sendError(reply, 400, 'invalid_request', `invalid: ${names(body.error)}`);
    try {
      const referral = startReferral(deps, body.data, actorOf(req.user));
      req.log.info({ referral: referral.ref, item: referral.conversation_id, specialty: referral.specialty, urgency: referral.urgency }, 'referral started');
      return { referral };
    } catch (err) {
      if (err instanceof ReferralPatientNotFound) return sendError(reply, 404, 'not_found');
      throw err;
    }
  });
}
