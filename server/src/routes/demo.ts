import type { FastifyInstance, FastifyReply } from 'fastify';
import { INVENTORY_PAGE_SIZE, type DemoLeadsRemoved, type DemoLeadsResponse } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { buildDemoLeads, buildWorkedLeads, countDemoAgents, countDemoLeads, DEMO_AGENTS, insertDemoLeads, removeDemoLeads } from '../demo/index.js';
import { requireAdmin, sendError } from '../http.js';
import { failed, findTool, searchAnswer } from './inventory.js';

const CALL_TIMEOUT_MS = 15_000;
const EXISTS = 'Demo data is already there. Remove it first.';

/** Demo leads about the real inventory (LD-26), added and removed by the admin from Settings. */
export async function demoRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const admin = { preHandler: requireAdmin };

  const counts = (): DemoLeadsResponse => ({ count: countDemoLeads(deps.db), agents: countDemoAgents(deps.db) });

  app.get('/api/demo-leads', admin, async (): Promise<DemoLeadsResponse> => counts());

  app.post(
    '/api/demo-leads',
    { ...admin, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req, reply): Promise<DemoLeadsResponse | FastifyReply> => {
      if (countDemoLeads(deps.db) > 0 || countDemoAgents(deps.db) > 0) return sendError(reply, 409, 'demo_exists', EXISTS);
      const tool = findTool(deps, 'search_listings');
      if (!tool) return sendError(reply, 503, 'inventory_unavailable', 'The inventory server is not connected.');
      let items;
      try {
        items = searchAnswer.parse(
          await deps.tools.callJson(tool, { status: 'active', limit: INVENTORY_PAGE_SIZE, sort: 'newest' }, AbortSignal.timeout(CALL_TIMEOUT_MS)),
        ).items;
      } catch (err) {
        return failed(req, reply, tool, err);
      }
      const now = new Date();
      const leads = [...buildDemoLeads(items, now), ...buildWorkedLeads(items, now)];
      if (leads.length === 0) return sendError(reply, 502, 'inventory_empty', 'The inventory has no active listings to ask about.');
      // Checked again inside the write: another request may have added a batch while this one waited for the server.
      if (insertDemoLeads(deps.db, leads, DEMO_AGENTS) === 0) return sendError(reply, 409, 'demo_exists', EXISTS);
      return counts();
    },
  );

  app.delete('/api/demo-leads', admin, async (): Promise<DemoLeadsRemoved> => ({ removed: removeDemoLeads(deps.db), count: 0, agents: 0 }));
}
