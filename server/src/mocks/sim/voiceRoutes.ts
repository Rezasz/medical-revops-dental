import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Patient } from '../../integrations/contracts/pms.js';
import type { MockContext } from '../app.js';
import { bearerGuard } from '../mcp.js';
import { refuse } from '../messaging/outbox.js';
import { voiceFailure } from '../voice/api.js';
import { AnswerBody, CalleeBody, CallerBody, DeskBody } from '../voice/admin.js';
import { answerOutbound, callerHangsUp, callerSays, getDesk, listCallees, listMockCalls, newCallerNumber, setCallee, setDesk, simulateInboundCall } from '../voice/calls.js';
import { CALL_SCRIPTS } from '../voice/scripts.js';
import { CALL_PAGE, shapeCalls } from './callPage.js';

// The Calls page and the routes behind it (FD-128). The page carries no secret; everything under /sim/api/voice/ needs the
// simulator token, never FD-63's admin token. The routes call the voice provider's own functions in this process: the voice
// module's poll runs a call's steps and posts its events, so nothing here delivers anything. Nothing here reads the store or
// a voice secret at registration, because the simulator is also loaded without the voice module.
// This file never imports routes.ts (the cycle scan stays as it is), so it keeps its own copy of the page headers; the
// test compares them with the other pages'.

const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";

function sendPage(reply: FastifyReply, html: string): FastifyReply {
  return reply
    .header('content-security-policy', CONTENT_SECURITY_POLICY)
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .type('text/html; charset=utf-8')
    .send(html);
}

const inboundKeys = CALL_SCRIPTS.filter((s) => s.direction === 'inbound').map((s) => s.key) as [string, ...string[]];
/** The one body that differs from the admin path's: the page never sends a number, so the mocks pick it. */
const InboundBody = z.object({ patient_id: z.string().max(64).optional(), script: z.enum(inboundKeys).optional() }).strict();

function nameOf(ctx: MockContext, patientId: string): string | null {
  const patient = ctx.store.get<Patient>('patient', patientId);
  return patient ? `${patient.first_name} ${patient.last_name}` : null;
}

export function registerSimVoice(app: FastifyInstance, ctx: MockContext): void {
  app.get('/sim/call', async (_req, reply) => sendPage(reply, CALL_PAGE));

  // The token check is an onRequest hook of this scope, so it covers /sim/api/voice only and runs before a body is parsed.
  void app.register(
    async (api) => {
      api.addHook('onRequest', bearerGuard(ctx.secret('MOCKS_SIMULATOR_TOKEN')));

      api.get('/calls', async () => shapeCalls({ calls: listMockCalls(ctx), callees: listCallees(ctx), nameOf: (id) => nameOf(ctx, id) }));

      api.post('/inbound', async (req, reply) => {
        const body = InboundBody.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          let from: string;
          if (body.data.patient_id !== undefined) {
            const patient = ctx.store.get<Patient>('patient', body.data.patient_id);
            if (!patient) return reply.code(404).send({ error: 'not_found' });
            if (!patient.phone) return reply.code(409).send({ error: 'no_phone' });
            from = patient.phone;
          } else {
            from = newCallerNumber(ctx);
          }
          return simulateInboundCall(ctx, { from, ...body.data });
        } catch (err) {
          return voiceFailure(reply, err);
        }
      });

      api.post('/calls/:id/caller', async (req, reply) => {
        const body = CallerBody.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          return callerSays(ctx, (req.params as { id: string }).id, body.data.text);
        } catch (err) {
          return voiceFailure(reply, err);
        }
      });

      api.post('/calls/:id/hangup', async (req, reply) => {
        try {
          callerHangsUp(ctx, (req.params as { id: string }).id);
          return { ok: true };
        } catch (err) {
          return voiceFailure(reply, err);
        }
      });

      api.post('/calls/:id/answer', async (req, reply) => {
        const body = AnswerBody.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          answerOutbound(ctx, (req.params as { id: string }).id, body.data.as, body.data.script);
          return { ok: true };
        } catch (err) {
          return voiceFailure(reply, err);
        }
      });

      api.get('/desk', async () => ({ state: getDesk(ctx) }));

      api.post('/desk', async (req, reply) => {
        const body = DeskBody.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        setDesk(ctx, body.data.state);
        return { state: body.data.state };
      });

      api.get('/callees', async () => ({ callees: listCallees(ctx) }));

      api.post('/callees', async (req, reply) => {
        const body = CalleeBody.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          setCallee(ctx, body.data.phone, body.data.mode, body.data.script);
          return { ok: true };
        } catch (err) {
          return voiceFailure(reply, err);
        }
      });

      // Which scripts there are, never their lines: the page offers them by key.
      api.get('/scripts', async () => ({ scripts: CALL_SCRIPTS.map(({ key, direction, lang }) => ({ key, direction, lang })) }));
    },
    { prefix: '/sim/api/voice' },
  );
}
