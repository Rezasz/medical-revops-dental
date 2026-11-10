// The CRM mirror's only writer (spec §6.8 "Sync"): every write to the crm_* tables goes through here, each apply in one
// transaction, so a reader never sees half a sync. What Dentrix sends is mirrored to the minimum the record panel,
// list and patient page need: a visit's note, patient notes, documents and the waitlist are never kept.
// Also the one lock that full, incremental and one-patient runs share.

import type { SyncCounts } from '../contracts.js';
import { nowIso, tx, type Db } from '../db/core.js';
import type { Appointment, Balance, Patient, Provider, TreatmentPlan } from '../integrations/contracts/pms.js';
import { normalisePhone } from '../lib/phone.js';

export interface FullSnapshot {
  /** the change log's head, read before anything else */
  head: number;
  providers: Provider[];
  patients: Patient[];
  appointments: Appointment[];
  plans: TreatmentPlan[];
  balances: Balance[];
  /** the dates the visit walk covered: a local visit inside it that Dentrix did not list is gone */
  range: { from: string; to: string };
}

export interface ChangesPage {
  /** the cursor the page was read from; the write is refused when the stored one has moved since */
  from: number;
  to: number;
  patients: Patient[];
  removedPatients: string[];
  appointments: Appointment[];
  removedAppointments: string[];
  /** each patient's plans as Dentrix lists them now: their local plans are replaced */
  planOwners: { patientId: string; plans: TreatmentPlan[] }[];
  /** plans whose owner is no longer known: removed by id */
  removedPlans: string[];
  /** every balance, replacing every local one; null when the page carried no balance change */
  balances: Balance[] | null;
}

export interface PatientOverview {
  patient: Patient;
  /** upcoming and recent visits */
  visits: Appointment[];
  openPlans: TreatmentPlan[];
  balance: Balance | null;
}

/** Another run moved the cursor while this one fetched: nothing of this page was written. */
export class CursorMovedError extends Error {
  override name = 'CursorMovedError';
  constructor() {
    super('crm cursor moved');
  }
}

export const zeroCounts = (): SyncCounts => ({ patients: 0, appointments: 0, plans: 0, balances: 0, removed: 0 });

/** First name, last name, phone digits and email, lower-cased with accents removed. */
export function searchText(p: Pick<Patient, 'first_name' | 'last_name' | 'phone' | 'email'>): string {
  const parts = [p.first_name, p.last_name, p.phone ? p.phone.replace(/\D/g, '') : '', p.email ?? ''];
  return parts
    .filter((s) => s !== '')
    .join(' ')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

// ------------------------------------------------------------------------------------------------ rows

function upsertPatient(db: Db, p: Patient, at: string): void {
  db.prepare(
    `INSERT INTO crm_patients (id, first_name, last_name, date_of_birth, phone, email, household_id, preferred_channel,
       preferred_language, contact_sms, contact_email, contact_phone, insurance_carrier, insurance_plan_type,
       insurance_member_last4, recall_type, recall_due, last_visit, medical_alert, status, pms_created_at, pms_updated_at,
       search, synced_at)
     VALUES (@id, @first_name, @last_name, @date_of_birth, @phone, @email, @household_id, @preferred_channel,
       @preferred_language, @contact_sms, @contact_email, @contact_phone, @insurance_carrier, @insurance_plan_type,
       @insurance_member_last4, @recall_type, @recall_due, @last_visit, @medical_alert, @status, @pms_created_at,
       @pms_updated_at, @search, @synced_at)
     ON CONFLICT (id) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name,
       date_of_birth = excluded.date_of_birth, phone = excluded.phone, email = excluded.email,
       household_id = excluded.household_id, preferred_channel = excluded.preferred_channel,
       preferred_language = excluded.preferred_language, contact_sms = excluded.contact_sms,
       contact_email = excluded.contact_email, contact_phone = excluded.contact_phone,
       insurance_carrier = excluded.insurance_carrier, insurance_plan_type = excluded.insurance_plan_type,
       insurance_member_last4 = excluded.insurance_member_last4, recall_type = excluded.recall_type,
       recall_due = excluded.recall_due, last_visit = excluded.last_visit, medical_alert = excluded.medical_alert,
       status = excluded.status, pms_created_at = excluded.pms_created_at, pms_updated_at = excluded.pms_updated_at,
       search = excluded.search, synced_at = excluded.synced_at`,
  ).run({
    id: p.id,
    first_name: p.first_name,
    last_name: p.last_name,
    date_of_birth: p.date_of_birth,
    // One form per number, the one findCrmPatientsByAddress normalises a thread's address to: two spellings Dentrix
    // accepts (+4402071234567, +442071234567) must find both holders. A number the normaliser refuses is kept as sent
    // and matches no thread. `search` keeps the digits as sent.
    phone: normalisePhone(p.phone) ?? p.phone,
    email: p.email,
    household_id: p.household_id,
    preferred_channel: p.preferred_channel,
    preferred_language: p.preferred_language,
    contact_sms: p.contact_prefs.sms ? 1 : 0,
    contact_email: p.contact_prefs.email ? 1 : 0,
    contact_phone: p.contact_prefs.phone ? 1 : 0,
    insurance_carrier: p.insurance?.carrier ?? null,
    insurance_plan_type: p.insurance?.plan_type ?? null,
    insurance_member_last4: p.insurance?.member_id_last4 ?? null,
    recall_type: p.recall_type,
    recall_due: p.recall_due,
    last_visit: p.last_visit,
    medical_alert: p.medical_alert ? 1 : 0,
    status: p.status,
    pms_created_at: p.created_at,
    pms_updated_at: p.updated_at,
    search: searchText(p),
    synced_at: at,
  });
}

/** The visit without its note: a note is clinical free text and is fetched live, never kept. */
function upsertAppointment(db: Db, a: Appointment, at: string): void {
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by,
       pms_updated_at, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET patient_id = excluded.patient_id, provider_id = excluded.provider_id,
       date = excluded.date, start = excluded.start, end = excluded.end, type = excluded.type,
       procedures = excluded.procedures, status = excluded.status, booked_by = excluded.booked_by,
       pms_updated_at = excluded.pms_updated_at, synced_at = excluded.synced_at`,
  ).run(a.id, a.patient_id, a.provider_id, a.date, a.start, a.end, a.type, JSON.stringify(a.procedures), a.status, a.booked_by, a.updated_at, at);
}

function upsertPlan(db: Db, p: TreatmentPlan, at: string): void {
  db.prepare(
    `INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET patient_id = excluded.patient_id, created_on = excluded.created_on,
       status = excluded.status, items = excluded.items, synced_at = excluded.synced_at`,
  ).run(p.id, p.patient_id, p.created_on, p.status, JSON.stringify(p.items), at);
}

function upsertBalance(db: Db, b: Balance, at: string): void {
  db.prepare(
    `INSERT INTO crm_balances (patient_id, as_of, total_cents, d0_30, d31_60, d61_90, d90_plus, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (patient_id) DO UPDATE SET as_of = excluded.as_of, total_cents = excluded.total_cents,
       d0_30 = excluded.d0_30, d31_60 = excluded.d31_60, d61_90 = excluded.d61_90, d90_plus = excluded.d90_plus,
       synced_at = excluded.synced_at`,
  ).run(b.patient_id, b.as_of, b.total_cents, b.aging.d0_30, b.aging.d31_60, b.aging.d61_90, b.aging.d90_plus, at);
}

function upsertProvider(db: Db, p: Provider, at: string): void {
  db.prepare(
    `INSERT INTO crm_providers (id, name, kind, synced_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, synced_at = excluded.synced_at`,
  ).run(p.id, p.name, p.kind, at);
}

/** A patient and every row of theirs; the number of rows removed. */
function removePatientRows(db: Db, patientId: string): number {
  let removed = 0;
  removed += db.prepare('DELETE FROM crm_appointments WHERE patient_id = ?').run(patientId).changes;
  removed += db.prepare('DELETE FROM crm_treatment_plans WHERE patient_id = ?').run(patientId).changes;
  removed += db.prepare('DELETE FROM crm_balances WHERE patient_id = ?').run(patientId).changes;
  removed += db.prepare('DELETE FROM crm_patients WHERE id = ?').run(patientId).changes;
  return removed;
}

const OPEN_TREATMENT = `
  UPDATE crm_patients SET
    open_treatment_count = (
      SELECT COUNT(*) FROM crm_treatment_plans p, json_each(p.items) i
      WHERE p.patient_id = crm_patients.id AND p.status = 'open' AND json_extract(i.value, '$.status') = 'proposed'),
    open_treatment_cents = (
      SELECT COALESCE(SUM(json_extract(i.value, '$.fee_cents')), 0) FROM crm_treatment_plans p, json_each(p.items) i
      WHERE p.patient_id = crm_patients.id AND p.status = 'open' AND json_extract(i.value, '$.status') = 'proposed')`;

/** Proposed items in open plans, for the given patients (every patient when ids is null). */
function recomputeOpenTreatment(db: Db, ids: Iterable<string> | null): void {
  if (ids === null) {
    db.prepare(OPEN_TREATMENT).run();
    return;
  }
  const list = [...new Set(ids)];
  if (list.length === 0) return;
  db.prepare(`${OPEN_TREATMENT} WHERE id IN (SELECT value FROM json_each(?))`).run(JSON.stringify(list));
}

// ------------------------------------------------------------------------------------------------ sync state

function storedCursor(db: Db): number | null {
  const row = db.prepare('SELECT last_seq FROM crm_sync_state WHERE id = 1').get() as { last_seq: number | null } | undefined;
  return row?.last_seq ?? null;
}

function setCursor(db: Db, from: number, to: number, at: string): void {
  if (storedCursor(db) !== from) throw new CursorMovedError();
  db.prepare('UPDATE crm_sync_state SET last_seq = ?, synced_at = ? WHERE id = 1').run(to, at);
}

function ensureState(db: Db, at: string): void {
  db.prepare('INSERT INTO crm_sync_state (id, synced_at) VALUES (1, ?) ON CONFLICT (id) DO NOTHING').run(at);
}

/** Where the mirror stands: the applied change-log position and whether a full sync ever finished. */
export function syncCursor(db: Db): { lastSeq: number | null; fullSyncedAt: string | null } {
  const row = db.prepare('SELECT last_seq, full_synced_at FROM crm_sync_state WHERE id = 1').get() as
    | { last_seq: number | null; full_synced_at: string | null }
    | undefined;
  return { lastSeq: row?.last_seq ?? null, fullSyncedAt: row?.full_synced_at ?? null };
}

/** A full or incremental run's outcome, for the status. A failure keeps the last good counts. */
export function recordRun(db: Db, kind: 'full' | 'incremental', outcome: { ok: boolean; error_class: string | null; counts: SyncCounts }): void {
  tx(db, () => {
    const at = nowIso();
    ensureState(db, at);
    if (outcome.ok) {
      db.prepare(
        `UPDATE crm_sync_state SET last_run_at = ?, last_run_kind = ?, last_ok_at = ?, last_error_class = NULL,
           last_counts = ?, synced_at = ? WHERE id = 1`,
      ).run(at, kind, at, JSON.stringify(outcome.counts), at);
    } else {
      db.prepare('UPDATE crm_sync_state SET last_run_at = ?, last_run_kind = ?, last_error_class = ?, synced_at = ? WHERE id = 1').run(
        at,
        kind,
        outcome.error_class ?? 'error',
        at,
      );
    }
  });
}

// ------------------------------------------------------------------------------------------------ applies

/** Local rows Dentrix no longer lists: patients, plans, balances, providers, and visits inside the walked range. */
function removeUnlisted(db: Db, snap: FullSnapshot): number {
  const listed = (ids: string[]): string => JSON.stringify(ids);
  const patientIds = listed(snap.patients.map((p) => p.id));
  let removed = 0;
  removed += db
    .prepare('DELETE FROM crm_appointments WHERE date BETWEEN ? AND ? AND id NOT IN (SELECT value FROM json_each(?))')
    .run(snap.range.from, snap.range.to, listed(snap.appointments.map((a) => a.id))).changes;
  removed += db.prepare('DELETE FROM crm_appointments WHERE patient_id NOT IN (SELECT value FROM json_each(?))').run(patientIds).changes;
  removed += db.prepare('DELETE FROM crm_treatment_plans WHERE id NOT IN (SELECT value FROM json_each(?))').run(listed(snap.plans.map((p) => p.id))).changes;
  removed += db.prepare('DELETE FROM crm_treatment_plans WHERE patient_id NOT IN (SELECT value FROM json_each(?))').run(patientIds).changes;
  removed += db.prepare('DELETE FROM crm_balances WHERE patient_id NOT IN (SELECT value FROM json_each(?))').run(listed(snap.balances.map((b) => b.patient_id))).changes;
  removed += db.prepare('DELETE FROM crm_providers WHERE id NOT IN (SELECT value FROM json_each(?))').run(listed(snap.providers.map((p) => p.id))).changes;
  removed += db.prepare('DELETE FROM crm_patients WHERE id NOT IN (SELECT value FROM json_each(?))').run(patientIds).changes;
  return removed;
}

/** A full sync's snapshot in one transaction: the mirror becomes what Dentrix listed, and the cursor its head. */
export function applyFull(db: Db, snap: FullSnapshot): SyncCounts {
  return tx(db, () => {
    const at = nowIso();
    for (const p of snap.providers) upsertProvider(db, p, at);
    for (const p of snap.patients) upsertPatient(db, p, at);
    for (const a of snap.appointments) upsertAppointment(db, a, at);
    for (const p of snap.plans) upsertPlan(db, p, at);
    for (const b of snap.balances) upsertBalance(db, b, at);
    let removed = 0;
    removed += removeUnlisted(db, snap);
    recomputeOpenTreatment(db, null);
    const counts: SyncCounts = {
      patients: snap.patients.length,
      appointments: snap.appointments.length,
      plans: snap.plans.length,
      balances: snap.balances.length,
      removed,
    };
    ensureState(db, at);
    db.prepare(
      `UPDATE crm_sync_state SET last_seq = ?, full_synced_at = ?, last_run_at = ?, last_run_kind = 'full', last_ok_at = ?,
         last_error_class = NULL, last_counts = ?, synced_at = ? WHERE id = 1`,
    ).run(snap.head, at, at, at, JSON.stringify(counts), at);
    return counts;
  });
}

/** One page of changes and its cursor, together. Throws CursorMovedError, writing nothing, when the cursor moved. */
export function applyChangesPage(db: Db, page: ChangesPage): SyncCounts {
  return tx(db, () => {
    const at = nowIso();
    if (storedCursor(db) !== page.from) throw new CursorMovedError();
    const counts = zeroCounts();
    const touched = new Set<string>();
    for (const p of page.patients) {
      upsertPatient(db, p, at);
      touched.add(p.id);
    }
    for (const a of page.appointments) upsertAppointment(db, a, at);
    for (const id of page.removedAppointments) counts.removed += db.prepare('DELETE FROM crm_appointments WHERE id = ?').run(id).changes;
    for (const owner of page.planOwners) {
      const keep = JSON.stringify(owner.plans.map((p) => p.id));
      counts.removed += db
        .prepare('DELETE FROM crm_treatment_plans WHERE patient_id = ? AND id NOT IN (SELECT value FROM json_each(?))')
        .run(owner.patientId, keep).changes;
      for (const p of owner.plans) upsertPlan(db, p, at);
      counts.plans += owner.plans.length;
      touched.add(owner.patientId);
    }
    for (const id of page.removedPlans) {
      const owner = db.prepare('SELECT patient_id FROM crm_treatment_plans WHERE id = ?').pluck().get(id) as string | undefined;
      if (owner === undefined) continue;
      counts.removed += db.prepare('DELETE FROM crm_treatment_plans WHERE id = ?').run(id).changes;
      touched.add(owner);
    }
    if (page.balances) {
      const keep = JSON.stringify(page.balances.map((b) => b.patient_id));
      counts.removed += db.prepare('DELETE FROM crm_balances WHERE patient_id NOT IN (SELECT value FROM json_each(?))').run(keep).changes;
      for (const b of page.balances) upsertBalance(db, b, at);
      counts.balances += page.balances.length;
    }
    // Last, so a patient Dentrix no longer has wins over anything fetched for them on the same page.
    for (const id of page.removedPatients) {
      counts.removed += removePatientRows(db, id);
      touched.delete(id);
    }
    recomputeOpenTreatment(db, touched);
    counts.patients += page.patients.length;
    counts.appointments += page.appointments.length;
    setCursor(db, page.from, page.to, at);
    return counts;
  });
}

/** Moves the cursor over changes that carry nothing to mirror. Throws CursorMovedError when it moved meanwhile. */
export function advanceCursor(db: Db, from: number, to: number): void {
  tx(db, () => setCursor(db, from, to, nowIso()));
}

/** One patient's chart at a glance; their older history is left as it is. */
export function applyPatientOverview(db: Db, ov: PatientOverview): SyncCounts {
  return tx(db, () => {
    const at = nowIso();
    const id = ov.patient.id;
    const counts = zeroCounts();
    upsertPatient(db, ov.patient, at);
    counts.patients = 1;
    for (const a of ov.visits) upsertAppointment(db, a, at);
    counts.appointments = ov.visits.length;
    // A plan open here but not open in Dentrix was closed or removed there; the next incremental brings back a closed one.
    counts.removed += db
      .prepare("DELETE FROM crm_treatment_plans WHERE patient_id = ? AND status = 'open' AND id NOT IN (SELECT value FROM json_each(?))")
      .run(id, JSON.stringify(ov.openPlans.map((p) => p.id))).changes;
    for (const p of ov.openPlans) upsertPlan(db, p, at);
    counts.plans = ov.openPlans.length;
    if (ov.balance) {
      upsertBalance(db, ov.balance, at);
      counts.balances = 1;
    } else {
      counts.removed += db.prepare('DELETE FROM crm_balances WHERE patient_id = ?').run(id).changes;
    }
    recomputeOpenTreatment(db, [id]);
    return counts;
  });
}

/**
 * The patient's mirrored visits that still read scheduled or confirmed, other than those listed: what Dentrix's
 * overview left out, so a cancel there has not reached the mirror. In id order, for a stable order of batches.
 */
export function unlistedLiveVisitIds(db: Db, patientId: string, listed: readonly string[]): string[] {
  return db
    .prepare(
      "SELECT id FROM crm_appointments WHERE patient_id = ? AND status IN ('scheduled', 'confirmed') AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY id",
    )
    .pluck()
    .all(patientId, JSON.stringify(listed)) as string[];
}

/** Visits re-read from Dentrix by id: each as Dentrix answered, and the ids it no longer has, in one transaction. */
export function applyRereadVisits(db: Db, patientId: string, visits: readonly Appointment[], missing: readonly string[]): SyncCounts {
  return tx(db, () => {
    const at = nowIso();
    const counts = zeroCounts();
    for (const a of visits) upsertAppointment(db, a, at);
    counts.appointments = visits.length;
    for (const id of missing) counts.removed += db.prepare('DELETE FROM crm_appointments WHERE id = ? AND patient_id = ?').run(id, patientId).changes;
    return counts;
  });
}

/** A patient Dentrix no longer has, with every row of theirs; the number of rows removed. */
export function removePatient(db: Db, patientId: string): number {
  return tx(db, () => removePatientRows(db, patientId));
}

// ------------------------------------------------------------------------------------------------ the run lock

export interface CrmLock {
  /**
   * Resolves true once held; false after waitMs, or at once when `signal` aborts (or already has). Takes a free lock at
   * once, before the caller's next await.
   */
  acquire(waitMs: number, signal?: AbortSignal): Promise<boolean>;
  release(): void;
  held(): boolean;
  /** Resolves when nothing holds the lock and nobody waits for it. */
  idle(): Promise<void>;
}

function createLock(): CrmLock {
  let busy = false;
  const waiting: ((got: boolean) => void)[] = [];
  let idlers: (() => void)[] = [];
  return {
    acquire(waitMs, signal) {
      if (signal?.aborted) return Promise.resolve(false);
      if (!busy) {
        busy = true;
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        // Out of the queue at the wait's end, or as soon as the caller lets go: an abandoned wait never takes the lock.
        const leave = (): void => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', leave);
          const at = waiting.indexOf(handOver);
          if (at >= 0) waiting.splice(at, 1);
          resolve(false);
        };
        const timer = setTimeout(leave, waitMs);
        timer.unref?.();
        function handOver(got: boolean): void {
          clearTimeout(timer);
          signal?.removeEventListener('abort', leave);
          resolve(got);
        }
        signal?.addEventListener('abort', leave, { once: true });
        waiting.push(handOver);
      });
    },
    release() {
      const next = waiting.shift();
      // Handed straight to the next waiter: the lock is never free in between.
      if (next) return next(true);
      busy = false;
      const done = idlers;
      idlers = [];
      for (const resolve of done) resolve();
    },
    held: () => busy,
    idle() {
      if (!busy) return Promise.resolve();
      return new Promise<void>((resolve) => idlers.push(resolve));
    },
  };
}

// One lock per database: the app has one, and each test its own.
const locks = new WeakMap<Db, CrmLock>();

export function crmLock(db: Db): CrmLock {
  let lock = locks.get(db);
  if (!lock) {
    lock = createLock();
    locks.set(db, lock);
  }
  return lock;
}
