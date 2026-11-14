// The help centre's one server read (plan FD-82): the two buttons' targets. Any signed-in user. The articles are
// files in the web bundle, so nothing else is served and nothing is stored.

export interface HelpConfig {
  /** the patient simulator's browser-reachable address; null when the env has none, and always null outside fictional mode */
  simulator_url: string | null;
  /** where Contact support writes to; null when the env has none */
  support_email: string | null;
}

export interface HelpApi {
  'GET /api/help/config': { res: HelpConfig };
}

export const HELP_ROUTES = ['GET /api/help/config'] as const satisfies readonly (keyof HelpApi)[];
