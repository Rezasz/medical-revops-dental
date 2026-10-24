import { createAiEngine } from './ai/index.js';
import { createAgentPins } from './auth/pins.js';
import { createBitrixClient } from './bitrix/index.js';
import type { AppDeps } from './deps.js';
import { createHandover } from './handover/index.js';
import { createChatModel } from './llm/index.js';
import { createPropertyTools } from './mcp/index.js';
import { createPortals, type PortalsOptions } from './portals/index.js';
import { createNotifier } from './push/index.js';
import { createWhatsApp, type WhatsAppOpts } from './wa/index.js';
import { createAgentObserver } from './wa-agents/index.js';

/** Test seams for the smoke test; production passes none. */
export interface ServiceOpts {
  whatsapp?: WhatsAppOpts;
  portals?: PortalsOptions;
  /** keep these services as already set on deps (e.g. fakes behind our own interfaces) */
  keep?: ReadonlyArray<'chatModel' | 'tools' | 'bitrix'>;
}

/**
 * Replaces the stubs on deps with the real services. Factories read each other from deps at call
 * time, so the order here does not matter and deps is mutated in place rather than rebuilt.
 */
export function wireServices(deps: AppDeps, opts: ServiceOpts = {}): void {
  const keep = new Set(opts.keep ?? []);
  const wa = createWhatsApp(deps, opts.whatsapp);
  deps.waSessions = wa.sessions;
  deps.waSender = wa.sender;
  if (!keep.has('chatModel')) deps.chatModel = createChatModel(deps);
  if (!keep.has('tools')) deps.tools = createPropertyTools(deps);
  if (!keep.has('bitrix')) deps.bitrix = createBitrixClient(deps);
  deps.ai = createAiEngine(deps);
  deps.handover = createHandover(deps);
  deps.pins = createAgentPins(deps);
  deps.portals = createPortals(deps, opts.portals);
  deps.agentObserver = createAgentObserver(deps);
  deps.notifier = createNotifier(deps);
}
