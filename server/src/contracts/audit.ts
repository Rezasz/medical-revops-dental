// The audit log: who did what to which record (spec §6.4, §6.12). Admin-only to read.

import type { IsoTime } from './common.js';

/**
 * Every audit action and the detail keys it may carry. Later tasks add their actions here, one line each.
 * Detail values are ids, keys and codes only: never names, phone numbers, emails, message text, setting values or secrets.
 */
export const AUDIT_ACTIONS = {
  'session.sign_in': ['method'], // method: admin | pin | password
  'session.sign_in_failed': ['method', 'reason'], // reason: bad_credentials | locked | inactive | void
  'session.sign_out': [],
  'settings.change': ['key'],
  'staff.create': [],
  'staff.update': ['fields'], // comma list of field names
  'staff.deactivate': [],
  'staff.activate': [],
  'staff.pin_issue': [],
  'staff.password_issue': [],
  'session.password_change': [],
  'session.password_change_failed': ['reason'], // reason: bad_credentials | locked | void | inactive
  'integration.create': ['kind', 'provider'],
  'integration.update': ['fields'], // comma list of field names
  'integration.secret_set': ['secret'], // the secret's name, never its value
  'integration.secret_clear': ['secret'],
  'integration.enable': [],
  'integration.disable': [],
  'integration.test': ['status'], // ok | error
  'team.create': ['key'],
  'team.update': ['fields'], // comma list of field names
  'team.members': [],
  'team.delete': [],
  'label.create': ['key'],
  'label.update': ['fields'], // comma list of field names
  'label.delete': [],
  'promise_targets.update': ['fields'], // comma list of target names
  'connector.call': ['role', 'tool'], // the role key and the contract's tool name, never arguments or results
  'crm.sync_request': ['kind'], // full | incremental
  'patient.view': ['section'], // record | visits | plans | conversations | playground | tests
  'patient.list': ['filter'], // the filter chip, never the search text
  'patient.update': ['fields'], // comma list of field names
  'patient.create': [],
  'gate.outreach_pause': [],
  'gate.outreach_resume': [],
  'gate.allowlist_add': [], // the phone is never audit detail
  'gate.allowlist_remove': [],
  'conversation.view': [],
  'conversation.link_patient': ['patient_id', 'previous_patient_id', 'identity'], // mirror ids or null; identity: verified | unverified | unknown
  'conversation.list': [], // the owner's (break-glass) list reads, at most once per ten minutes
  'conversation.start': ['channel'], // target patient:<mirror id>; the channel, never the address
  'test_suite.create': [], // target test_suite:<id>
  'test_suite.update': ['fields'], // comma list of field names
  'test_suite.delete': [],
  'test_run.start': ['suite'], // target test_run:<id>; the suite id
  'test_run.stop': ['reason'], // staff
  'guardrail.toggle': ['card', 'on'], // target guardrail:<id>; the card id and its new state
  'guardrail.edit': ['card', 'reset'], // target guardrail:<id>; never the rule's words
  'guardrail.custom.create': [], // target guardrail:custom_<n>; never the title or rule
  'guardrail.custom.update': ['fields'], // comma list of field names, only those that changed
  'guardrail.custom.delete': [],
  'knowledge.create': ['source'], // target knowledge:<id>; text | file | pdf
  'knowledge.update': ['fields'], // comma list of field names
  'knowledge.review': [],
  'knowledge.delete': [],
  'knowledge.past_chats.scan': ['read', 'suggested', 'sent', 'stopped'], // counts only; sent: model calls; stopped: true when it ended early
  'knowledge.past_chats.approve': [], // target chat_answer:<id>
  'knowledge.past_chats.dismiss': [],
  'macro.create': [], // target macro:<id>; never the title, reply or actions
  'macro.update': ['fields'], // target macro:<id>; comma list of field names, only when one changed
  'macro.delete': [], // target macro:<id>
  'macro.reorder': [], // target macro:order
  'scenario.create': ['key'], // target scenario:<key>
  'scenario.update': ['key', 'field', 'from', 'to'], // one entry per changed field; from and to only for policy, enabled, priority and team_key
  'scenario.delete': ['key'],
  'assistant.language': ['code', 'on'], // target language:<code>; the code and its new state
  'workflow.create': ['key', 'from'], // target workflow:<key>; from: blank or the copied workflow's key
  'workflow.update': ['key', 'version'],
  'workflow.status': ['key', 'to', 'count'], // to: on | off; count: the preview's count when switched on, else null
  'workflow.archive': ['key'],
  'workflow.run_pause': ['key', 'run'], // target run:<id>
  'workflow.run_resume': ['key', 'run'],
  'workflow.run_stop': ['key', 'run'],
  'exception.action': ['check', 'action', 'outcome'], // target exception:<conversation id>
  'workflow.run_now': ['key'], // target workflow:<key>; "Check now" and "Prepare now"
  'demo.play_night': ['from', 'to'], // target night:<id>; the night's window, as ISO times
  'assistant.propose': ['kind', 'proposal'], // target proposal:<id>; never its args, a body, a name or a token
  'assistant.decide': ['kind', 'proposal', 'decision', 'outcome'], // decision: approve | decline | expire; outcome: done, a code, declined or expired
  'call.view': ['call'], // target call:<id>; at most once per reader and call every 10 minutes (FD-64)
  'call.callback': ['callback_id'], // target call:<id> or patient:<id>; a staff Call back's booking (FD-65)
  'review.reply_post': ['review', 'platform'], // target review:<id>; a staff member's public reply, posted (FD-70)
  'review.dismiss': ['review'], // target review:<id>; No reply needed (FD-70)
  'review.suggest': ['review', 'count'], // target review:<id>; Who might this be? asked, the count only (FD-70)
  'review.link': ['review', 'patient'], // target review:<id>; a staff member's pick (FD-70)
  'review.follow_up': ['review', 'conversation'], // target review:<id>; the private follow-up item (FD-70)
  'review.sync': [], // Sync now (FD-70)
  'review.platform_connect': ['platform'], // target platform:<key> (FD-71)
  'review.platform_disconnect': ['platform'], // target platform:<key> (FD-71)
  'review_request.links': ['count', 'rotate'], // target workflow:review_requests; the saved link settings, counts only (FD-71)
  'call.log': ['call'], // target call:<id>; a hand-logged staff call, never its note (FD-103)
  'site.page_create': ['key'], // target site_page:<id>; the page's key (FD-68)
  'site.page_archive': [], // target site_page:<id>
  'site.publish': ['version'], // target site_page:<id>; the new published version
  'site.discard': [], // target site_page:<id>; the draft set back to the published page
  'site.restore': ['version'], // target site_page:<id>; the version copied into the draft
  'content.create': ['item', 'type'], // target content:<id>; New item (FD-75)
  'content.generate': ['item', 'type'], // target content:<id>; Generate content, the saved draft (FD-75)
  'content.update': ['item'], // target content:<id> (FD-75)
  'content.delete': ['item'], // target content:<id> (FD-75)
  'content.submit': ['item', 'status'], // target content:<id>; status: in_review | needs_consent (FD-75)
  'content.approve': ['item'], // target content:<id>; a named staff member's approval (FD-75)
  'content.decline': ['item'], // target content:<id>; never the note (FD-75)
  'content.schedule': ['item'], // target content:<id> (FD-75)
  'content.unschedule': ['item'], // target content:<id> (FD-75)
  'content.mark_published': ['item'], // target content:<id> (FD-75)
  'content.consent_request': ['item', 'patient', 'outcome'], // target content:<id>; outcome: sent | blocked | failed (FD-75)
  'content.consent_check': ['item', 'patient', 'result'], // target content:<id>; result: on_file | needed | unknown (FD-75)
  'form.create': ['key'], // FD-69
  'form.update': ['fields'], // FD-69
  'form.enable': [], // FD-69
  'form.disable': [], // FD-69
  'chat_trigger.create': [], // FD-69
  'chat_trigger.update': ['fields'], // FD-69
  'chat_trigger.status': ['enabled'], // FD-69
  'chat_trigger.delete': [], // FD-69
  'visibility.refresh': [], // Refresh now (FD-74)
  'visibility.query_add': ['query'], // the provider's question id (q_0013), never the text (FD-74)
  'visibility.query_remove': ['query'], // the provider's question id, never the text (FD-74)
  'content.automation_on': ['automation'], // target content_automation:<key> (FD-76)
  'content.automation_off': ['automation'], // target content_automation:<key> (FD-76)
  'content.automation_run': ['automation', 'count'], // target content_automation:<key>; Run now, the drafts made (FD-76)
  'social.account_connect': ['account', 'network'], // target social_account:<id> (FD-77)
  'social.account_disconnect': ['account', 'network'], // target social_account:<id> (FD-77)
  'social.settings': ['account', 'auto_publish', 'route_inbox'], // target social_account:<id> (FD-77)
  'social.publish': ['item', 'account', 'outcome'], // target content:<id>; outcome: published | failed (FD-77)
  'social.comment_hide': ['conversation'], // target conversation:<id> (FD-77)
  'ads.campaign_create': ['platform'], // target ad_campaign:<id>; never the campaign's name (FD-73)
  'ads.campaign_status': ['status'], // target ad_campaign:<id>; on | off (FD-73)
  'demo.history': ['days'], // target demo:history; the days of the window written (FD-78)
  'integration.models': ['tasks'], // target settings:integration.models; comma list of changed task keys, never model names (FD-83)
  'integration.tools_sync': ['count', 'status'], // target integration:<id>; tools stored, ok | error (FD-83)
  'integration.tool_allow': ['tool'], // target integration:<id>; the contract's tool name (FD-83)
  'integration.tool_block': ['tool'], // target integration:<id>; the contract's tool name (FD-83)
  'integration.models_check': ['task', 'status'], // target integration:<id> of the task's provider's enabled row, else settings:integration.models; ok | error (FD-83)
  'survey.settings': ['enabled'], // target settings:survey; the survey's new state, never the delay (FD-84)
  'test_run.compare': ['suite'], // target test_suite:<id>; the comparison's suite id, never a model name (FD-105)
  'demo.reset': ['history'], // target demo:reset; on | off, whether the history is regenerated after the reset (FD-87)
} as const satisfies Record<string, readonly string[]>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export type AuditActorKind = 'staff' | 'break_glass' | 'system' | 'assistant' | 'anonymous';

export type AuditDetail = Record<string, string | number | boolean | null>;

export interface AuditEntryView {
  id: number;
  at: IsoTime;
  actor_kind: AuditActorKind;
  actor_id: number | null;
  /** the staff member's name, "Owner (break-glass)", "System" or "Assistant"; null for anonymous */
  actor_name: string | null;
  action: AuditAction;
  target_kind: string | null;
  target_id: string | null;
  detail: AuditDetail;
}

export interface AuditQuery {
  action?: string;
  actor_id?: string;
  target_kind?: string;
  target_id?: string;
  /** id cursor: only entries older than this id */
  before?: string;
  /** default 50, at most 200 */
  limit?: string;
}

export interface AuditPage {
  entries: AuditEntryView[];
  /** pass as `before` for the next older page; null when there is none */
  next_before: number | null;
}

export interface AuditApi {
  'GET /api/audit': { query: AuditQuery; res: AuditPage };
}

export const AUDIT_ROUTES = [
  'GET /api/audit',
] as const satisfies readonly (keyof AuditApi)[];
