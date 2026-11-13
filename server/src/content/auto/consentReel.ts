// "When a patient signs photo consent → before-and-after reel" (FD-76, spec §6.9): once a practice day (the first tick after
// 05:45), the patients with a completed cosmetic visit (D9972, D9975, D2962 or D8090, FD-18's mirror, at most 30) from
// on_since's practice date and in the last 90 days whose signed photo consent FD-75's consentOnFile finds on file get one
// video script featuring them, once per patient, ever. Only `on_file` makes a reel: a patient without it, or with a
// Dentrix that did not answer, takes no claim, so a later day may. The script is fixed text: the patient's name, the
// procedure and the visit date never enter it. Run now skips the daily slot only. Logs carry patient ids and counts.

import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import type { Actor } from '../../exceptions/types.js';
import { addDays, localParts } from '../../lib/time.js';
import { claimDaily } from '../../workflows/daily.js';
import type { ContentAutomation } from '../automations.js';
import { consentOnFile } from '../core.js';
import { createItem } from '../store.js';

const SYSTEM: Actor = { kind: 'system' };
const SLOT_KEY = 'content:consent_reel';
const SLOT_AT = '05:45';
const WINDOW_DAYS = 90;
const MAX_PATIENTS = 30;
const TITLE = 'Same smile, new confidence';
const BODY = "Hook: Same smile, new confidence.\n\nScene 1: Before\nScene 2: After\n\nOn-screen text: Ask us what's right for your smile.";
const VISUAL = "Before-and-after photos of the smile, cropped to the teeth, from the practice's own library";

export const consentReel: ContentAutomation = {
  key: 'consent_reel',
  label: 'Before-and-after reels',
  trigger: 'When a patient signs photo consent → before-and-after reel',
  order: 50,
  async run(deps, ctx, signal) {
    const { db } = deps;
    // Consent lives in Dentrix: with no practice-system connector there is nothing to read, and the day is not used.
    if (!deps.connectors.forRole('pms')) {
      ctx.note('no_connector');
      return ctx.made();
    }
    if (!ctx.manual && !claimDaily(db, SLOT_KEY, SLOT_AT, ctx.now, ctx.profile)) return ctx.made();
    const today = localParts(ctx.now, PRACTICE_TIME_ZONE).date;
    const sinceOn = localParts(new Date(ctx.on_since), PRACTICE_TIME_ZONE).date;
    const windowStart = addDays(today, -WINDOW_DAYS);
    const from = sinceOn > windowStart ? sinceOn : windowStart;
    const patients = db
      .prepare(
        `SELECT a.patient_id FROM crm_appointments a JOIN crm_patients p ON p.id = a.patient_id
         WHERE a.status = 'completed' AND a.date >= ? AND a.date <= ?
           AND EXISTS (SELECT 1 FROM json_each(a.procedures) j WHERE j.value IN ('D9972', 'D9975', 'D2962', 'D8090'))
           AND 'reel:' || a.patient_id NOT IN (SELECT source_ref FROM content_automation_runs WHERE automation = 'consent_reel')
         GROUP BY a.patient_id ORDER BY MAX(a.date) DESC, a.patient_id LIMIT ?`,
      )
      .pluck()
      .all(from, today, MAX_PATIENTS) as string[];
    for (const patientId of patients) {
      if (signal.aborted) break;
      const ref = `reel:${patientId}`;
      if (ctx.claimed(ref)) continue;
      if ((await consentOnFile(deps, patientId, signal)) !== 'on_file' || signal.aborted) continue;
      const item = ctx.claim(ref, () =>
        createItem(
          db,
          { type: 'video_script', title: TITLE, body: BODY, visual: VISUAL, channels: ['instagram', 'facebook'], tags: [], featured_patient_id: patientId, source: 'consent_reel', source_ref: patientId, ai: false },
          SYSTEM,
        ),
      );
      if (item) await ctx.submit(item);
    }
    return ctx.made();
  },
};
