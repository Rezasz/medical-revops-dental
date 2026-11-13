import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { E164 } from '../../integrations/contracts/mockProvider.js';
import { VoiceText } from '../../integrations/contracts/mockVoice.js';
import type { MockContext } from '../app.js';
import { bearerGuard } from '../mcp.js';
import { refuse } from '../messaging/outbox.js';
import { voiceFailure } from './api.js';
import { CALLEE_MODES, answerOutbound, callerHangsUp, callerSays, listMockCalls, setCallee, setDesk, simulateInboundCall } from './calls.js';
import { CALL_SCRIPTS } from './scripts.js';

const keysOf = (direction: 'inbound' | 'outbound'): [string, ...string[]] => {
  const keys = CALL_SCRIPTS.filter((s) => s.direction === direction).map((s) => s.key);
  return keys as [string, ...string[]];
};

export const InboundBody = z.object({ from: E164, script: z.enum(keysOf('inbound')).optional(), patient_id: z.string().max(64).optional() }).strict();
export const CallerBody = z.object({ text: VoiceText }).strict();
export const AnswerBody = z.object({ as: z.enum(['person', 'machine', 'decline']), script: z.enum(keysOf('outbound')).optional() }).strict();
export const DeskBody = z.object({ state: z.enum(['free', 'busy']) }).strict();
export const CalleeBody = z.object({ phone: E164, mode: z.enum(CALLEE_MODES), script: z.enum(keysOf('outbound')).optional() }).strict();
const ListQuery = z.object({ party: z.string().min(1).max(40).optional() });

/**
 * The simulator's way in for app tests and scripted demos, behind the admin token (the core guard covers
 * `/admin/clock` and `/admin/reset` only). The simulator module's own routes mirror these with its token. Bodies are
 * held to the provider's rules before anything is stored: text over 1,600 characters is a 400 and queues nothing.
 */
export function registerVoiceAdmin(app: FastifyInstance, ctx: MockContext, kick: () => void): void {
  void app.register(async (admin) => {
    admin.addHook('onRequest', bearerGuard(ctx.env.MOCKS_ADMIN_TOKEN));

    admin.get('/admin/voice/calls', async (req, reply) => {
      const query = ListQuery.safeParse(req.query);
      if (!query.success) return refuse(reply, query.error);
      return { calls: listMockCalls(ctx, query.data) };
    });

    admin.post('/admin/voice/inbound', async (req, reply) => {
      const body = InboundBody.safeParse(req.body);
      if (!body.success) return refuse(reply, body.error);
      try {
        const result = simulateInboundCall(ctx, body.data);
        kick();
        return result;
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });

    admin.post('/admin/voice/calls/:id/caller', async (req, reply) => {
      const body = CallerBody.safeParse(req.body);
      if (!body.success) return refuse(reply, body.error);
      try {
        const result = callerSays(ctx, (req.params as { id: string }).id, body.data.text);
        kick();
        return result;
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });

    admin.post('/admin/voice/calls/:id/hangup', async (req, reply) => {
      try {
        callerHangsUp(ctx, (req.params as { id: string }).id);
        kick();
        return { ok: true };
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });

    admin.post('/admin/voice/calls/:id/answer', async (req, reply) => {
      const body = AnswerBody.safeParse(req.body);
      if (!body.success) return refuse(reply, body.error);
      try {
        answerOutbound(ctx, (req.params as { id: string }).id, body.data.as, body.data.script);
        kick();
        return { ok: true };
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });

    admin.post('/admin/voice/desk', async (req, reply) => {
      const body = DeskBody.safeParse(req.body);
      if (!body.success) return refuse(reply, body.error);
      setDesk(ctx, body.data.state);
      return { state: body.data.state };
    });

    admin.post('/admin/voice/callees', async (req, reply) => {
      const body = CalleeBody.safeParse(req.body);
      if (!body.success) return refuse(reply, body.error);
      try {
        setCallee(ctx, body.data.phone, body.data.mode, body.data.script);
        return { ok: true };
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });
  });
}
