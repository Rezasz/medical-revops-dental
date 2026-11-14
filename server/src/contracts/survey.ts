// The satisfaction survey (FD-84, spec §6.11): one question after a resolution, one setting for the admin. The routes
// answer settings, the fixed texts and a count; never a patient, a score beside a name, or a message.

export interface SurveySettings {
  enabled: boolean;
  /** minutes after the resolution, 15 to 1440 */
  delay_minutes: number;
}

export interface SurveyApi {
  'GET /api/survey/settings': { res: { settings: SurveySettings; preview: { en: string; es: string }; answered_30d: number } };
  'PUT /api/survey/settings': { body: SurveySettings; res: { settings: SurveySettings } };
}

export const SURVEY_ROUTES = ['GET /api/survey/settings', 'PUT /api/survey/settings'] as const satisfies readonly (keyof SurveyApi)[];
