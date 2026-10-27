// Shared shapes for the whole app. Imported by the server and (type-only) by the web client,
// so this file has no imports and no runtime code beyond constant tables.
// Owned by the orchestrator: tasks ask for changes, they do not edit it.

// ───────────────────────────── Domain ─────────────────────────────

/** The original lead types. Portal parsers map to them, so they can be renamed but never retired (LD-22). */
export const BUILT_IN_CATEGORIES = ['offplan', 'secondary', 'rental'] as const;
export type BuiltInCategory = (typeof BUILT_IN_CATEGORIES)[number];

/** A lead type's key: a playbook row the admin may have added. Unknown keys are refused where they are written. */
export type Category = string;
/** Same rule as the CHECK on playbooks.category (migration 003). */
export const CATEGORY_KEY_PATTERN = '^[a-z][a-z0-9_]{1,29}$';
export const MAX_LEAD_TYPES = 20;

export const SOURCES = ['bayut', 'propertyfinder', 'whatsapp'] as const;
export type LeadSource = (typeof SOURCES)[number];
export type PortalSource = Exclude<LeadSource, 'whatsapp'>;

export const LEAD_STATUSES = [
  'new',
  'chatting',
  'qualified',
  'needs_agent',
  'handed_over',
  'contacted',
  'viewing',
  'won',
  'lost',
  'personal',
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Statuses an agent may set on their own lead (spec §5). */
export const AGENT_SETTABLE_STATUSES = ['contacted', 'viewing', 'won', 'lost'] as const;
export type AgentSettableStatus = (typeof AGENT_SETTABLE_STATUSES)[number];

/** A lead with one of these statuses is never joined by a new inbound message (spec §6). */
export const CLOSED_STATUSES = ['won', 'lost', 'personal'] as const;

/** Statuses in which a lead counts as "currently assigned" to its agent (agent observer, My leads). */
export const ASSIGNED_STATUSES = ['handed_over', 'contacted', 'viewing'] as const;

export type Actor = 'system' | 'ai' | 'admin' | 'agent';
export type MessageAuthor = 'lead' | 'ai' | 'admin' | 'agent' | 'system';
export type MessageDirection = 'in' | 'out';
export type LeadEventType = 'created' | 'status' | 'assigned' | 'ai_paused' | 'ai_resumed';

/**
 * attention_reason is free text that always starts with one of these kinds, e.g.
 * "ai_error: timeout after 60s". Non-null means the lead shows "Needs you".
 */
export type AttentionKind = 'ai_error' | 'mcp_error' | 'handover_to_admin' | 'not_on_whatsapp';

/** ai_paused_until value used after a handover: the AI stays off until the admin resumes it. */
export const AI_PAUSE_FOREVER = '9999-12-31T00:00:00.000Z';

/** All timestamps are UTC ISO-8601 strings as produced by Date.prototype.toISOString(). */
export type IsoTime = string;

export interface Agent {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  /** E.164, unique */
  whatsapp: string;
  categories: Category[];
  bitrix_user_id: string | null;
  bayut_agent_ref: string | null;
  pf_agent_ref: string | null;
  active: boolean;
  last_assigned_at: IsoTime | null;
  created_at: IsoTime;
  /** true when 3 lockouts in 24 h voided the PIN (admin must send a new one) or no PIN was ever issued */
  pin_void: boolean;
  /** set while the agent is locked out after 5 wrong PINs */
  pin_locked_until: IsoTime | null;
  /** a made-up agent for showing Reports (LD-28): read-only, never sent to or picked for a lead */
  demo: boolean;
}

export interface PlaybookField {
  /** snake_case key used in leads.collected */
  key: string;
  label: string;
  required: boolean;
}

export interface Playbook {
  category: Category;
  /** the type's name, shown everywhere and to agents */
  label: string;
  /** one line telling the AI when to choose this type */
  when_to_use: string;
  /** a retired type stays on its leads but is no longer offered to the AI or for new assignments */
  active: boolean;
  built_in: boolean;
  sort_order: number;
  system_prompt: string;
  fields: PlaybookField[];
  /** placeholders: {lead_name} {listing_ref} */
  opening_message: string;
  /** placeholders: {agent_first_name} {lead_name} */
  handover_message_to_lead: string;
  /** placeholders: {lead_name} {lead_phone} {category} {summary} {listing_ref} {source} {wa_link} {app_link} */
  agent_message_template: string;
  updated_at: IsoTime;
}

export interface Lead {
  id: number;
  source: LeadSource;
  /** portal lead id; for whatsapp leads the E.164 phone plus creation time */
  external_id: string;
  name: string | null;
  phone: string;
  email: string | null;
  category: Category | null;
  status: LeadStatus;
  attention_reason: string | null;
  collected: Record<string, string>;
  summary: string | null;
  listing_ref: string | null;
  portal_agent_ref: string | null;
  agent_id: number | null;
  bitrix_lead_id: string | null;
  bitrix_sync_error: string | null;
  opening_sent_at: IsoTime | null;
  ai_paused_until: IsoTime | null;
  /** made up to show the app (LD-26): never sent to WhatsApp, Bitrix or push, left out of reports */
  demo: boolean;
  created_at: IsoTime;
  updated_at: IsoTime;
  // raw_payload is stored but never leaves the server.
}

export interface Message {
  id: number;
  lead_id: number;
  direction: MessageDirection;
  author: MessageAuthor;
  /** set when the message came through an agent's own WhatsApp (agent observer) */
  agent_id: number | null;
  text: string;
  wa_message_id: string | null;
  created_at: IsoTime;
}

export interface LeadEvent {
  id: number;
  lead_id: number;
  type: LeadEventType;
  from_status: LeadStatus | null;
  to_status: LeadStatus | null;
  agent_id: number | null;
  actor: Actor;
  created_at: IsoTime;
}

export type WaOwner = 'business' | `agent:${number}`;
export type WaSessionStatus = 'unlinked' | 'waiting_qr' | 'linked' | 'logged_out';

export interface WaSessionView {
  owner: WaOwner;
  status: WaSessionStatus;
  /** PNG data URL of the current QR while status is waiting_qr, else null */
  qr_data_url: string | null;
  /** E.164 of the linked account once linked */
  linked_number: string | null;
}

export type LlmProvider = 'openai' | 'deepinfra';

export interface AppSettings {
  llm_provider: LlmProvider;
  llm_model: string;
  auto_assign_round_robin: boolean;
  /** E.164 numbers the business session ignores */
  ignore_numbers: string[];
}

export type SessionUser = { role: 'admin' } | { role: 'agent'; agent_id: number };

/** Name of the signed session cookie; its value is app.signCookie(sessions.id). */
export const SESSION_COOKIE = 'ld_session';

// ───────────────────────────── Service interfaces ─────────────────────────────

/** A WhatsApp message normalised by the session manager. No Baileys types leak past wa/. */
export interface WaInbound {
  owner: WaOwner;
  wa_message_id: string;
  /** 'user' is a 1:1 chat with a person; everything else is dropped by both pipelines */
  chat_kind: 'user' | 'group' | 'broadcast' | 'status' | 'newsletter' | 'other';
  /** E.164 of the other party in a 1:1 chat, null when it cannot be resolved (e.g. unmapped LID) */
  remote_phone: string | null;
  /** true when sent from the linked account itself */
  from_me: boolean;
  /** message text; null for media without a caption */
  text: string | null;
  media_kind: 'audio' | 'image' | 'video' | 'document' | 'sticker' | 'other' | null;
  timestamp: IsoTime;
  /** A lead's voice note on the business number, downloadable on demand (LD-20); absent otherwise. */
  audio?: WaAudio;
}

export interface WaAudio {
  /** duration and size as WhatsApp reports them, before any download */
  seconds: number | null;
  bytes: number | null;
  mime: string;
  download(): Promise<Buffer>;
}

/** Stored text of a voice note: the tag alone, or the tag, a space and the transcript. */
export const VOICE_NOTE_TAG = '[voice note]';

/** One Baileys session per owner (spec §6). */
export interface WaSessions {
  /** Start (or restart) linking: creates the socket; status becomes waiting_qr until scanned. */
  link(owner: WaOwner): Promise<WaSessionView>;
  /** Current QR as a PNG data URL, or null. */
  qr(owner: WaOwner): string | null;
  status(owner: WaOwner): WaSessionView;
  /** Logs out, deletes DATA_DIR/wa-auth/{owner}, status unlinked. */
  unlink(owner: WaOwner): Promise<WaSessionView>;
  /** At startup: reconnect every owner that has saved auth state. */
  restoreAll(): Promise<void>;
  stopAll(): Promise<void>;
}

export type SendError = 'not_linked' | 'not_on_whatsapp' | 'rate_limited' | 'send_failed';
export type SendResult = { ok: true; wa_message_id: string } | { ok: false; error: SendError };

/** The business number: the only session that ever sends. */
export interface WaSender {
  status(): WaSessionView;
  isOnWhatsApp(phone: string): Promise<boolean>;
  /**
   * Sends to a lead's phone and stores the message (direction out, given author).
   * Checks isOnWhatsApp before the first message to the number and sets attention_reason
   * (not_on_whatsapp) when it is not. Applies typing 1–3 s and the rate limits.
   */
  sendToLead(leadId: number, text: string, author: 'ai' | 'admin' | 'system'): Promise<SendResult>;
  /** Sends to any number without storing or logging the text (PINs, agent handovers, admin alerts). */
  sendToNumber(phone: string, text: string): Promise<SendResult>;
}

/** Read-only observer for messages seen on an agent's own WhatsApp (spec §6). */
export interface AgentChatObserver {
  onAgentMessage(agentId: number, msg: WaInbound): Promise<void>;
}

export interface ToolDef {
  /** MCP tools are named {server}__{tool} */
  name: string;
  description: string;
  /** JSON Schema object for the arguments */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** raw JSON string as produced by the model */
  arguments: string;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolDef[];
  signal?: AbortSignal;
  /** overrides for Check; normally read from settings on every call */
  provider?: LlmProvider;
  model?: string;
  max_tokens?: number;
}

export interface ChatResponse {
  content: string | null;
  tool_calls: ToolCall[];
}

export type CheckResult = { ok: true; latency_ms: number } | { ok: false; error: string };

export interface ChatModel {
  /** Throws on provider errors. */
  complete(req: ChatRequest): Promise<ChatResponse>;
  /** Sends one small tool-call request with the given provider/model. */
  check(provider: LlmProvider, model: string): Promise<CheckResult>;
  /** Speech to text with the provider in use (LD-20). Throws on provider errors or no transcriber. */
  transcribe(audio: Buffer, mime: string, signal?: AbortSignal): Promise<string>;
}

export interface McpServerStatus {
  name: string;
  connected: boolean;
  tool_count: number;
  error: string | null;
}

/** MCP property tools (spec §8). */
export interface PropertyTools {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Tools of every connected server, named {server}__{tool}. */
  list(): ToolDef[];
  /** Calls a tool; result text truncated to 8000 chars. Throws on MCP errors. */
  call(name: string, args: unknown, signal?: AbortSignal): Promise<string>;
  /**
   * Calls a tool for its data (LD-23): the structuredContent, a list unwrapped from {result}, else the text
   * parsed as JSON. Not truncated: for screens, never for the AI. Throws on MCP errors and on text that is not JSON.
   */
  callJson(name: string, args: unknown, signal?: AbortSignal): Promise<unknown>;
  status(): McpServerStatus[];
}

/** Bitrix24 via the inbound webhook (spec §10). High-level methods never throw. */
export interface BitrixClient {
  /** Raw call to BITRIX_WEBHOOK_URL + method + '.json'. Throws on error. */
  call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T>;
  /**
   * Find (crm.duplicate.findbycomm by phone) or create (crm.lead.add) the Bitrix lead and save
   * bitrix_lead_id. Retries 3 times with backoff, then sets bitrix_sync_error. Clears the error on success.
   */
  ensureLead(leadId: number, firstMessage?: string): Promise<void>;
  /** crm.lead.update STATUS_ID/ASSIGNED_BY_ID, then crm.timeline.comment.add with summary + collected fields. */
  onQualified(leadId: number): Promise<void>;
  /** crm.timeline.comment.add on the lead's Bitrix lead (no-op without bitrix_lead_id). */
  addComment(leadId: number, text: string): Promise<void>;
  test(): Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface TestChatTurn {
  role: 'lead' | 'ai';
  text: string;
}

export interface TestChatToolCall {
  name: string;
  arguments: unknown;
  result: string;
}

export interface TestChatRequest {
  /** unsaved playbook edits; omitted → the saved playbook */
  playbook?: PlaybookInput;
  /** conversation so far, ending with the lead's newest message */
  transcript: TestChatTurn[];
  /** fields collected so far in this test session */
  collected?: Record<string, string>;
}

export interface TestChatResponse {
  transcript: TestChatTurn[];
  tool_calls: TestChatToolCall[];
  collected: Record<string, string>;
  qualified: boolean;
  error: string | null;
}

export interface AiEngine {
  /** Called once per debounced burst of lead messages. Decides itself whether it may reply. */
  onLeadMessages(leadId: number): Promise<void>;
  /** Real model + MCP tools, no WhatsApp, Bitrix or database writes. */
  testChat(category: Category, req: TestChatRequest): Promise<TestChatResponse>;
}

export type HandoverResult =
  | { outcome: 'assigned'; agent_id: number }
  | { outcome: 'needs_agent' }
  | { outcome: 'error'; error: string };

export type AssignResult = { ok: true } | { ok: false; error: string };

export interface Handover {
  /** Called after the AI set status qualified. Assigns (portal match / round-robin) or sets needs_agent. */
  onQualified(leadId: number): Promise<HandoverResult>;
  /** Sends both handover messages, sets handed_over + agent, last_assigned_at, pauses the AI, updates Bitrix. */
  assign(leadId: number, agentId: number, actor: Actor): Promise<AssignResult>;
}

export type PinIssueResult =
  | { ok: true }
  | { ok: false; error: 'whatsapp_not_linked' | 'send_failed' | 'agent_not_found' | 'agent_demo' };

export interface AgentPins {
  /** New random PIN, bcrypt-hashed, sent from the business number. Never returned. */
  issuePin(agentId: number): Promise<PinIssueResult>;
}

// ───────────────────────────── API ─────────────────────────────

export interface ApiError {
  error: string;
  message?: string;
}

export interface Ok {
  ok: true;
}

export type MeResponse = { role: 'admin' } | { role: 'agent'; agent: Agent };

export interface AdminLoginRequest {
  username: string;
  password: string;
}

export interface AgentLoginRequest {
  whatsapp: string;
  pin: string;
}

export interface WaMeResponse extends WaSessionView {
  /** WA_BUSINESS_NUMBER for the admin, the agent's whatsapp for an agent */
  expected_number: string;
  /** linked_number is set and differs from expected_number */
  mismatch: boolean;
}

export interface AgentInput {
  first_name: string;
  last_name: string;
  email: string | null;
  whatsapp: string;
  categories: Category[];
  bitrix_user_id: string | null;
  bayut_agent_ref: string | null;
  pf_agent_ref: string | null;
  active: boolean;
}

export interface AgentWithWa extends Agent {
  wa: WaSessionView;
}

export interface CreateAgentResponse {
  agent: Agent;
  pin: PinIssueResult;
}

export interface LeadListQuery {
  category?: Category;
  status?: LeadStatus;
  source?: LeadSource;
  /** "1" → only needs_agent */
  needs_agent?: '1';
  /** "1" → only leads with attention_reason */
  attention?: '1';
  /** name or phone substring */
  q?: string;
}

export interface LeadListItem extends Lead {
  agent_name: string | null;
  last_message_text: string | null;
  last_message_at: IsoTime | null;
  ai_paused: boolean;
}

/** How many demo leads there are (LD-26). */
export interface DemoLeadsResponse {
  count: number;
  /** demo agents (LD-28), added and removed with the demo leads */
  agents: number;
}

export interface DemoLeadsRemoved extends DemoLeadsResponse {
  removed: number;
}

export interface LeadDetail {
  lead: Lead;
  /** oldest first; includes agent-chat messages (agent_id set) */
  messages: Message[];
  /** the playbook fields of the lead's category, for showing collected/missing */
  fields: PlaybookField[];
  agent: Pick<Agent, 'id' | 'first_name' | 'last_name' | 'whatsapp'> | null;
  ai_paused: boolean;
}

export interface AssignRequest {
  agent_id: number;
}

export interface SendAsAdminRequest {
  text: string;
}

export interface SetStatusRequest {
  status: AgentSettableStatus;
}

export type PlaybookInput = Omit<Playbook, 'category' | 'updated_at' | 'built_in' | 'sort_order'>;

/** What any signed-in screen needs to show a type (GET /api/categories). */
export type LeadType = Pick<Playbook, 'category' | 'label' | 'active' | 'built_in'>;

export interface NewPlaybookRequest {
  label: string;
  when_to_use: string;
}

export interface SettingsResponse extends AppSettings {
  mcp: McpServerStatus[];
  /** which providers have an API key configured (keys themselves never leave the server) */
  providers_configured: Record<LlmProvider, boolean>;
}

export interface LlmSettingsRequest {
  provider: LlmProvider;
  model: string;
}

export type LlmSaveResponse = { ok: true; settings: SettingsResponse } | { ok: false; error: string };

/** Admin playground (LD-16): the tools the AI is offered, after the MCP_TOOLS allowlist. */
export interface PlaygroundToolsResponse {
  llm_provider: LlmProvider;
  llm_model: string;
  servers: McpServerStatus[];
  tools: ToolDef[];
}

export interface PlaygroundCallRequest {
  /** {server}__{tool}, one of PlaygroundToolsResponse.tools */
  name: string;
  arguments: Record<string, unknown>;
}

export type PlaygroundCallResponse = { ok: true; result: string; ms: number } | { ok: false; error: string; ms: number };

export interface PlaygroundTranscribeRequest {
  /** base64 of the audio file */
  audio_base64: string;
  mime: string;
}

export type PlaygroundTranscribeResponse = { ok: true; text: string; ms: number } | { ok: false; error: string; ms: number };

// ───────────────────────────── Inventory (LD-23) ─────────────────────────────
// The listings of the inventory MCP server, for people: no AI, so no model tokens.

export const INVENTORY_SEGMENTS = ['sale', 'rent', 'offplan'] as const;
export type InventorySegment = (typeof INVENTORY_SEGMENTS)[number];
/** The server's own sort names (search_listings). */
export const INVENTORY_SORTS = [
  'newest',
  'price_asc',
  'price_desc',
  'area_desc',
  'annual_rent_asc',
  'annual_rent_desc',
  'handover_asc',
  'handover_desc',
  'completion_desc',
] as const;
export type InventorySort = (typeof INVENTORY_SORTS)[number];
export const RENT_FREQUENCIES = ['yearly', 'monthly', 'weekly', 'daily'] as const;
export const SALE_TYPES = ['new', 'resale'] as const;
export const INVENTORY_PAGE_SIZE = 50;

/** Query string of GET /api/inventory: every value a string, as in the URL. */
export interface InventoryQuery {
  segment?: InventorySegment;
  text?: string;
  community?: string;
  building?: string;
  property_type?: string;
  bedrooms_min?: string;
  bedrooms_max?: string;
  price_min?: string;
  price_max?: string;
  area_min?: string;
  area_max?: string;
  furnishing?: string;
  rent_frequency?: (typeof RENT_FREQUENCIES)[number];
  annual_rent_min?: string;
  annual_rent_max?: string;
  sale_type?: (typeof SALE_TYPES)[number];
  developer?: string;
  project?: string;
  /** YYYY-MM-DD */
  handover_to?: string;
  completion_min?: string;
  down_payment_max?: string;
  post_handover?: 'true' | 'false';
  sort?: InventorySort;
  offset?: string;
}

export interface InventoryListing {
  id: string;
  reference_number: string | null;
  /** the portal page; null unless http(s) */
  url: string | null;
  title: string | null;
  property_type: string | null;
  segment: InventorySegment | null;
  bedrooms: number | null;
  is_studio: boolean | null;
  bathrooms: number | null;
  area_sqft: number | null;
  price: number | null;
  currency: string | null;
  rent_frequency: string | null;
  annual_rent: number | null;
  sale_type: string | null;
  project_name: string | null;
  developer_name: string | null;
  handover_date: string | null;
  completion_percentage: number | null;
  down_payment_pct: number | null;
  pre_handover_pct: number | null;
  handover_pct: number | null;
  post_handover_pct: number | null;
  emirate: string | null;
  community: string | null;
  sub_community: string | null;
  building: string | null;
  furnishing: string | null;
  listed_at: string | null;
}

export interface InventoryPage {
  total: number;
  offset: number;
  items: InventoryListing[];
}

export interface InventoryOption {
  value: string;
  listings: number;
}

/** A brochure (PDF) or a video of the agency's own; url is always http(s). */
export interface InventoryLink {
  url: string;
  title: string | null;
}

export interface InventoryPhoto {
  /** signed by the inventory server; expires within the hour */
  url: string;
  kind: 'photo' | 'floor_plan';
}

export interface InventoryInstallment {
  pct: number | null;
  stage: string | null;
  description: string | null;
}

/** One listing in full (LD-24), from get_listing. */
export interface InventoryListingDetail extends InventoryListing {
  /** plain text: the portal's HTML with line breaks kept and tags dropped */
  description: string | null;
  amenities: string[];
  /** stored photos and floor plans in the server's order; ones still downloading are left out */
  photos: InventoryPhoto[];
  brochures: InventoryLink[];
  videos: InventoryLink[];
  /** the first payment plan's installments; empty when there is none */
  installments: InventoryInstallment[];
  latitude: number | null;
  longitude: number | null;
  agent: { name: string | null; phone: string | null; whatsapp: string | null } | null;
}

/** Pick-list values for the filters, from market_summary; empty when the server has none. */
export interface InventoryOptions {
  communities: InventoryOption[];
  property_types: InventoryOption[];
  developers: InventoryOption[];
  furnishings: InventoryOption[];
}

// ───────────────────────────── Push notifications (LD-19) ─────────────────────────────

export interface PushKeyResponse {
  /** VAPID public key, base64url: the browser's applicationServerKey */
  public_key: string;
}

/** The browser's PushSubscription.toJSON(); the owner always comes from the session, never the body. */
export interface PushSubscribeRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushUnsubscribeRequest {
  endpoint: string;
}

export interface PushTestResponse {
  /** devices of the signed-in user that accepted the test */
  sent: number;
}

export interface BadgeResponse {
  /** admin: open leads that need them; agent: their leads not yet contacted */
  count: number;
}

/** What a notification shows; url is an in-app path opened on tap. */
export interface PushMessage {
  title: string;
  body: string;
  url: string;
  /** same tag replaces the earlier notification (one per lead) */
  tag: string;
}

export interface Notifier {
  /** Sends to every device of that user. Never throws; failures are logged without endpoints or text. */
  notify(to: SessionUser, msg: PushMessage): Promise<number>;
}

export interface ToggleRequest {
  enabled: boolean;
}

export interface IgnoreNumbersRequest {
  numbers: string[];
}

export type BitrixTestResponse = { ok: true } | { ok: false; error: string };

export interface ReportQuery {
  /** YYYY-MM-DD in Asia/Dubai, inclusive */
  from: string;
  /** YYYY-MM-DD in Asia/Dubai, inclusive */
  to: string;
  category?: Category;
  source?: LeadSource;
}

/** A figure for the range plus the same figure for the previous range of equal length. */
export interface Figure {
  value: number | null;
  previous: number | null;
}

export const FUNNEL_STAGES = [
  'new',
  'chatting',
  'qualified',
  'handed_over',
  'contacted',
  'viewing',
  'won',
  'lost',
] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export interface ReportOverview {
  range: { from: string; to: string; prev_from: string; prev_to: string };
  /** leads created in the range */
  leads: Figure;
  /** leads created in the range that reached qualified */
  qualified: Figure;
  /** qualified / leads, 0..1 */
  qualification_rate: Figure;
  /** seconds from a lead's first inbound message to the first AI reply */
  median_first_reply_s: Figure;
  /** seconds from a lead's first message to qualified */
  median_to_qualified_s: Figure;
  /** right now, ignores the range */
  needs_agent_now: number;
  by_source: { source: LeadSource; count: number }[];
  by_category: { category: Category | 'unknown'; count: number }[];
  /** leads created in the range that ever reached each stage (from lead_events) */
  funnel: { stage: FunnelStage; count: number }[];
  /** one row per Dubai day in the range */
  per_day: { date: string; leads: number; qualified: number }[];
}

export interface AgentReportRow {
  agent_id: number;
  name: string;
  assigned: number;
  contacted: number;
  viewing: number;
  won: number;
  lost: number;
  /** assigned and not won/lost */
  open: number;
  /** won / assigned, 0..1, null when nothing assigned */
  close_rate: number | null;
  median_handover_to_contacted_s: number | null;
  /** age now of the oldest assigned lead still handed_over (not contacted) */
  oldest_uncontacted_age_s: number | null;
}

export interface AgentCardData extends AgentReportRow {
  /** leads assigned per Dubai day in the range */
  per_day: { date: string; assigned: number }[];
}

export interface HealthResponse {
  ok: true;
  version: string;
}

/**
 * Every API route: key = "METHOD path", value = request shapes and response.
 * The web client is typed from this table; app.ts registers every key.
 */
export interface Api {
  'GET /api/health': { res: HealthResponse };

  // auth (LD-2)
  'POST /api/auth/admin/login': { body: AdminLoginRequest; res: MeResponse };
  'POST /api/auth/agent/login': { body: AgentLoginRequest; res: MeResponse };
  'POST /api/auth/logout': { res: Ok };
  'GET /api/auth/me': { res: MeResponse };

  // whatsapp (LD-1) — the signed-in user's own session only
  'GET /api/whatsapp/me': { res: WaMeResponse };
  'POST /api/whatsapp/me/link': { res: WaMeResponse };
  'POST /api/whatsapp/me/unlink': { res: WaMeResponse };

  // agents (LD-7) — admin
  'GET /api/agents': { res: AgentWithWa[] };
  'POST /api/agents': { body: AgentInput; res: CreateAgentResponse };
  'PATCH /api/agents/:id': { params: { id: string }; body: Partial<AgentInput>; res: Agent };
  'POST /api/agents/:id/pin': { params: { id: string }; res: PinIssueResult };
  'POST /api/agents/:id/whatsapp/unlink': { params: { id: string }; res: WaSessionView };

  // leads (LD-7) — admin sees all, an agent only their own
  'GET /api/leads': { query: LeadListQuery; res: LeadListItem[] };
  'GET /api/leads/:id': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/pause-ai': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/resume-ai': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/assign': { params: { id: string }; body: AssignRequest; res: LeadDetail };
  'POST /api/leads/:id/messages': { params: { id: string }; body: SendAsAdminRequest; res: LeadDetail };
  'POST /api/leads/:id/personal': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/bitrix-retry': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/status': { params: { id: string }; body: SetStatusRequest; res: LeadDetail };

  // playbooks (LD-6) — admin
  'GET /api/playbooks': { res: Playbook[] };
  'POST /api/playbooks': { body: NewPlaybookRequest; res: Playbook };
  'GET /api/categories': { res: LeadType[] };
  'PUT /api/playbooks/:category': { params: { category: Category }; body: PlaybookInput; res: Playbook };
  'POST /api/playbooks/:category/test': {
    params: { category: Category };
    body: TestChatRequest;
    res: TestChatResponse;
  };

  // settings (LD-3) — admin
  'GET /api/settings': { res: SettingsResponse };
  'PUT /api/settings/llm': { body: LlmSettingsRequest; res: LlmSaveResponse };
  'POST /api/settings/llm/check': { body: LlmSettingsRequest; res: CheckResult };
  'PUT /api/settings/auto-assign': { body: ToggleRequest; res: SettingsResponse };
  'PUT /api/settings/ignore-numbers': { body: IgnoreNumbersRequest; res: SettingsResponse };
  'POST /api/settings/bitrix/test': { res: BitrixTestResponse };

  // playground (LD-16) — admin
  'GET /api/playground/tools': { res: PlaygroundToolsResponse };
  'POST /api/playground/tools/call': { body: PlaygroundCallRequest; res: PlaygroundCallResponse };
  'POST /api/playground/transcribe': { body: PlaygroundTranscribeRequest; res: PlaygroundTranscribeResponse };

  // inventory (LD-23) — any signed-in user
  'GET /api/inventory': { query: InventoryQuery; res: InventoryPage };
  'GET /api/inventory/options': { res: InventoryOptions };
  'GET /api/inventory/:id': { params: { id: string }; res: InventoryListingDetail };

  // demo leads (LD-26) — admin
  'GET /api/demo-leads': { res: DemoLeadsResponse };
  'POST /api/demo-leads': { res: DemoLeadsResponse };
  'DELETE /api/demo-leads': { res: DemoLeadsRemoved };

  // push notifications (LD-19) — any signed-in user, for their own devices
  'GET /api/push/key': { res: PushKeyResponse };
  'POST /api/push/subscribe': { body: PushSubscribeRequest; res: { ok: true } };
  'POST /api/push/unsubscribe': { body: PushUnsubscribeRequest; res: { ok: true } };
  'POST /api/push/test': { res: PushTestResponse };
  'GET /api/badge': { res: BadgeResponse };

  // reports (LD-13)
  'GET /api/reports/overview': { query: ReportQuery; res: ReportOverview };
  'GET /api/reports/agents': { query: ReportQuery; res: AgentReportRow[] };
  'GET /api/reports/agents/:id': { params: { id: string }; query: ReportQuery; res: AgentCardData };
  'GET /api/reports/me': { query: ReportQuery; res: AgentCardData };
}

export type ApiRoute = keyof Api;

/** Runtime list of every API route (kept in sync with Api by a type check below). */
export const API_ROUTES = [
  'GET /api/health',
  'POST /api/auth/admin/login',
  'POST /api/auth/agent/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'GET /api/whatsapp/me',
  'POST /api/whatsapp/me/link',
  'POST /api/whatsapp/me/unlink',
  'GET /api/agents',
  'POST /api/agents',
  'PATCH /api/agents/:id',
  'POST /api/agents/:id/pin',
  'POST /api/agents/:id/whatsapp/unlink',
  'GET /api/leads',
  'GET /api/leads/:id',
  'POST /api/leads/:id/pause-ai',
  'POST /api/leads/:id/resume-ai',
  'POST /api/leads/:id/assign',
  'POST /api/leads/:id/messages',
  'POST /api/leads/:id/personal',
  'POST /api/leads/:id/bitrix-retry',
  'POST /api/leads/:id/status',
  'GET /api/playbooks',
  'POST /api/playbooks',
  'GET /api/categories',
  'PUT /api/playbooks/:category',
  'POST /api/playbooks/:category/test',
  'GET /api/settings',
  'PUT /api/settings/llm',
  'POST /api/settings/llm/check',
  'PUT /api/settings/auto-assign',
  'PUT /api/settings/ignore-numbers',
  'POST /api/settings/bitrix/test',
  'GET /api/playground/tools',
  'POST /api/playground/tools/call',
  'POST /api/playground/transcribe',
  'GET /api/inventory',
  'GET /api/inventory/options',
  'GET /api/inventory/:id',
  'GET /api/demo-leads',
  'POST /api/demo-leads',
  'DELETE /api/demo-leads',
  'GET /api/push/key',
  'POST /api/push/subscribe',
  'POST /api/push/unsubscribe',
  'POST /api/push/test',
  'GET /api/badge',
  'GET /api/reports/overview',
  'GET /api/reports/agents',
  'GET /api/reports/agents/:id',
  'GET /api/reports/me',
] as const satisfies readonly ApiRoute[];

// Fails to compile if a route is in Api but missing from API_ROUTES.
type _MissingRoutes = Exclude<ApiRoute, (typeof API_ROUTES)[number]>;
const _routesComplete: [_MissingRoutes] extends [never] ? true : _MissingRoutes = true;
void _routesComplete;

/** Portal webhooks (LD-8), outside /api. */
export const WEBHOOK_ROUTES = ['POST /webhooks/bayut', 'POST /webhooks/propertyfinder'] as const;
