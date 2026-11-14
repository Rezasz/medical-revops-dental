// The survey's one setting (FD-84, spec §6.11), admin only: on or off, and how long after a resolution the question
// goes. The GET adds the two fixed texts and the number of answers in the last 30 days. The audit records who changed
// it and the new state, never the delay. Staff never reach these routes: the survey's results are in Reports.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { SurveyApi } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';
import { now as clockNow } from '../lib/clock.js';
import { MAX_DELAY_MINUTES, MIN_DELAY_MINUTES, readSurveySettings, writeSurveySettings } from './settings.js';
import { answeredLast30Days } from './stats.js';
import { SURVEY_TEXT } from './texts.js';

const body = z.strictObject({
  enabled: z.boolean(),
  delay_minutes: z.number().int().min(MIN_DELAY_MINUTES).max(MAX_DELAY_MINUTES),
});

export async function surveyRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const admin = { preHandler: requireAdmin };

  app.get('/api/survey/settings', admin, async (): Promise<SurveyApi['GET /api/survey/settings']['res']> => ({
    settings: readSurveySettings(db),
    preview: { en: SURVEY_TEXT.en, es: SURVEY_TEXT.es },
    answered_30d: answeredLast30Days(db, clockNow()),
  }));

  app.put('/api/survey/settings', admin, async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return sendError(reply, 400, 'invalid_input');
    db.transaction(() => {
      writeSurveySettings(db, parsed.data);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'survey.settings', target: { kind: 'settings', id: 'survey' }, detail: { enabled: parsed.data.enabled } });
    }).immediate();
    const res: SurveyApi['PUT /api/survey/settings']['res'] = { settings: readSurveySettings(db) };
    return res;
  });
}
