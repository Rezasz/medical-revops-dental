import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import type { VoiceDialResponse, VoiceSayResponse } from '../../integrations/contracts/mockVoice.js';
import type { MockContext } from '../app.js';
import { bearerGuard } from '../mcp.js';
import { refuse } from '../messaging/outbox.js';
import { VoiceStateError, agentForward, agentHangUp, agentSay, placeOutboundCall } from './calls.js';

/**
 * A failed call function as a response: a bad body is 400 with field names only (FD-13's `refuse`), an unknown call 404
 * and a call in the wrong state 409, each with its code. Anything else is not ours to answer for and goes to the app's
 * error handler, which logs the class name and says 500.
 */
export function voiceFailure(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof ZodError) return refuse(reply, err);
  if (err instanceof VoiceStateError) return reply.code(err.code === 'not_found' ? 404 : 409).send({ error: err.code });
  throw err;
}

/** The provider's API behind its key: `GET /voice/v1/account`, and dial, say, forward and hangup. `kick` wakes the delivery step. */
export function registerVoiceApi(app: FastifyInstance, ctx: MockContext, kick: () => void): void {
  void app.register(async (scope) => {
    scope.addHook('onRequest', bearerGuard(ctx.secret('MOCK_VOICE_API_KEY')));

    scope.get('/voice/v1/account', async () => ({ ok: true }));

    scope.post('/voice/v1/calls', async (req, reply) => {
      try {
        const { id } = placeOutboundCall(ctx, req.body);
        kick();
        const response: VoiceDialResponse = { id, status: 'queued' };
        return reply.code(202).send(response);
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });

    scope.post('/voice/v1/calls/:id/say', async (req, reply) => {
      try {
        const turn = agentSay(ctx, (req.params as { id: string }).id, req.body);
        kick();
        const response: VoiceSayResponse = turn;
        return reply.send(response);
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });

    scope.post('/voice/v1/calls/:id/forward', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      try {
        agentForward(ctx, id);
        kick();
        return reply.send({ id });
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });

    scope.post('/voice/v1/calls/:id/hangup', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      try {
        agentHangUp(ctx, id);
        kick();
        return reply.send({ id });
      } catch (err) {
        return voiceFailure(reply, err);
      }
    });
  });
}
