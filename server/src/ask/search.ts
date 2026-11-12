// ⌘K search (plan FD-59): no model, at most five hits a group, accents and case folded. Every group reads through the
// function its page's route calls, for the asker, so it reaches exactly what that page shows them (PM consult 31):
// patients through the Patients list, conversations and items through the inbox list and its `q` rule (the title, or
// four digits of a phone address; never message text), workflows and scenarios through their stores. Settings,
// integrations and the audit log are never searched. An admins-only report is left out for staff by its kind's audience.

import { auditActorOf, recordAudit } from '../audit/index.js';
import { isAdmin, staffIdOf } from '../auth/roles.js';
import { PRACTICE_TIME_ZONE, SEARCH_QUERY_MAX, type Channel, type SearchGroup, type SearchHit, type SearchKind, type SessionUser } from '../contracts.js';
import { getConversation } from '../conversations/core.js';
import { listPatients } from '../crm/queries.js';
import { REPORT_KINDS } from '../dailyReports/kinds.js';
import type { ReportKind } from '../dailyReports/types.js';
import type { Db } from '../db/core.js';
import { EXCEPTION_CHECKS } from '../exceptions/checks.js';
import { recordListRead } from '../inbox/actions.js';
import { listInbox } from '../inbox/queries.js';
import { now as clockNow } from '../lib/clock.js';
import { weekdayOf, localParts, type LocalDate } from '../lib/time.js';
import { listScenarios } from '../assistant/scenarios.js';
import { listWorkflows } from '../workflows/store.js';

export const GROUP_LIMIT = 5;
/** The patient group needs two characters, as the Patients list's own search does in practice. */
const PATIENT_MIN = 2;

const LABELS: Record<SearchKind, string> = { patient: 'Patients', conversation: 'Conversations', item: 'Items', workflow: 'Workflows', scenario: 'Scenarios' };

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const DAYS: Record<ReturnType<typeof weekdayOf>, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthDay = (date: LocalDate): string => `${MONTHS[Number(date.slice(5, 7)) - 1] ?? ''} ${Number(date.slice(8, 10))}`;
const clock12 = (time: string): string => {
  const h = Number(time.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${time.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
};

/** "Thu 9:00 AM" inside the coming week, "Thu Nov 19 9:00 AM" beyond it. */
function visitLabel(date: LocalDate, start: string, today: LocalDate): string {
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const day = days >= 0 && days < 7 ? DAYS[weekdayOf(date)] : `${DAYS[weekdayOf(date)]} ${monthDay(date)}`;
  return `${day} ${clock12(start)}`;
}

const CHANNEL_LABEL: Record<Channel, string> = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', webchat: 'Web chat', voice: 'Voice', social: 'Social', form: 'Form' };

function patientHits(db: Db, text: string, today: LocalDate, onList?: () => void): SearchHit[] {
  if (fold(text).length < PATIENT_MIN) return [];
  const { patients } = listPatients(db, { q: text, limit: GROUP_LIMIT }, today);
  onList?.();
  return patients.map((p) => ({
    kind: 'patient',
    id: p.id,
    title: `${p.first_name} ${p.last_name}`.trim(),
    sub: p.next_visit ? `Next visit ${visitLabel(p.next_visit.date, p.next_visit.start, today)}` : p.recall ? `Recall due ${monthDay(p.recall.due)}` : null,
    href: `/patients/${p.id}`,
  }));
}

/** Open conversations and items by the inbox's own rule, as the user's inbox lists them (the work order). */
function inboxHits(db: Db, user: SessionUser, text: string): { conversations: SearchHit[]; items: SearchHit[] } {
  const staffId = staffIdOf(user);
  const at = clockNow();
  const list = (kind: 'patient' | 'operations') => listInbox(db, staffId, { q: text, kind, view: 'all', limit: GROUP_LIMIT }, at).items;
  const conversations = list('patient').map((i): SearchHit => ({
    kind: 'conversation',
    id: String(i.id),
    title: i.title,
    sub: `${i.channel ? CHANNEL_LABEL[i.channel] : 'Internal'} · ${i.team?.name ?? 'No team'} · ${i.status}`,
    href: `/inbox/${i.id}`,
  }));
  const items = list('operations').map((i): SearchHit => {
    const opsType = getConversation(db, i.id)?.ops_type ?? null;
    const what = EXCEPTION_CHECKS.find((c) => c.ops_type === opsType)?.label ?? (opsType === 'workflow_task' ? 'Workflow task' : 'Task');
    return { kind: 'item', id: String(i.id), title: i.title, sub: `${what} · ${i.team?.name ?? 'No team'} · ${i.status}`, href: `/inbox/${i.id}` };
  });
  // The owner's list read is break-glass use, audited as the inbox audits it, once however many groups it fed.
  if (user.kind === 'owner') recordListRead(db, { kind: 'break_glass' });
  return { conversations, items };
}

const PATTERN_LABEL = { cadence: 'Cadence', exception: 'Exception check', report: 'Report' } as const;

/** A workflow the asker may read: an admins-only report is the admins', by its kind's audience field and never by its key. */
function readableWorkflow(user: SessionUser, pattern: string, key: string, kinds: readonly ReportKind[]): boolean {
  if (pattern !== 'report' || isAdmin(user)) return true;
  const kind = kinds.find((k) => k.key === key);
  return kind !== undefined && kind.audience !== 'admins';
}

function workflowHits(db: Db, user: SessionUser, text: string, kinds: readonly ReportKind[]): SearchHit[] {
  const needle = fold(text);
  const describe = db.prepare('SELECT description FROM workflows WHERE key = ?').pluck();
  const hits: SearchHit[] = [];
  for (const wf of listWorkflows(db)) {
    if (!readableWorkflow(user, wf.pattern, wf.key, kinds)) continue;
    const description = (describe.get(wf.key) as string | undefined) ?? '';
    if (!fold(wf.name).includes(needle) && !fold(description).includes(needle)) continue;
    hits.push({ kind: 'workflow', id: wf.key, title: wf.name, sub: `${PATTERN_LABEL[wf.pattern]} · ${wf.status === 'on' ? 'On' : 'Off'}`, href: `/workflows/${wf.key}` });
    if (hits.length === GROUP_LIMIT) break;
  }
  return hits;
}

function scenarioHits(db: Db, text: string): SearchHit[] {
  const needle = fold(text);
  return listScenarios(db)
    .filter((s) => fold(s.title).includes(needle))
    .slice(0, GROUP_LIMIT)
    .map((s) => ({ kind: 'scenario', id: s.key, title: s.title, sub: `${s.policy === 'auto' ? 'Auto' : s.policy === 'draft' ? 'Draft' : 'Human'} · ${s.enabled ? 'On' : 'Off'}`, href: `/assistant/scenarios/${s.key}` }));
}

/**
 * The Patients group alone, for the `find_patients` tool: the Patients list's own search, at most five. It writes no
 * audit row: the tool records its own `patient.list`, so one ask is one row.
 */
export function searchPatients(db: Db, q: string): SearchHit[] {
  const text = q.trim().slice(0, SEARCH_QUERY_MAX).trim();
  return text === '' ? [] : patientHits(db, text, localParts(clockNow(), PRACTICE_TIME_ZONE).date);
}

/**
 * The groups for what was typed, empty ones left out, in the palette's order. `kinds` is the report kinds list, a
 * parameter so a test can bring an admins-audience kind (FD-52's weekly summary is the first).
 */
export function searchAll(db: Db, user: SessionUser, q: string, kinds: readonly ReportKind[] = REPORT_KINDS): SearchGroup[] {
  const text = q.trim().slice(0, SEARCH_QUERY_MAX).trim();
  if (text === '') return [];
  const today = localParts(clockNow(), PRACTICE_TIME_ZONE).date;
  const inbox = inboxHits(db, user, text);
  const found: Record<SearchKind, SearchHit[]> = {
    // The Patients page audits every list read, search text included, by its filter and never the text: this is that read.
    patient: patientHits(db, text, today, () => recordAudit(db, { actor: auditActorOf(user), action: 'patient.list', detail: { filter: 'all' } })),
    conversation: inbox.conversations,
    item: inbox.items,
    workflow: workflowHits(db, user, text, kinds),
    scenario: scenarioHits(db, text),
  };
  return (Object.keys(LABELS) as SearchKind[]).filter((kind) => found[kind].length > 0).map((kind): SearchGroup => ({ kind, label: LABELS[kind], hits: found[kind] }));
}
