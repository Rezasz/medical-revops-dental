// Attribution (FD-73, D14): which booked patients a campaign brought, from our own tables only. An attribution (FD-67)
// belongs to a campaign when its utm_campaign is the campaign's id or our own code in its final_url. Its booking is
// FD-69's hold, booked with its appointment, for an online booking; otherwise the first visit_booked that is not a
// reschedule on its conversation within 30 days after it. The appointment counts only while FD-18's mirror holds it
// scheduled, confirmed or completed, and once: for the latest attribution at or before its booking. Read-time SQL:
// nothing is written, and nothing about a patient, a booking or a conversion goes to an ad platform.

import type { Db } from '../db/core.js';
import type { AdCampaign } from '../integrations/contracts/ads.js';

/** The values an attribution keeps (FD-67's parseAttribution): anything else was never stored, so never matches. */
const UTM_VALUE = /^[A-Za-z0-9_.:-]{1,64}$/;
const BOOKING_DAYS = 30;

/** Pure: the `utm_campaign` in a final URL, when it is a value an attribution can hold; else null. */
export function campaignCode(finalUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(finalUrl);
  } catch {
    return null;
  }
  const code = url.searchParams.get('utm_campaign');
  return code !== null && UTM_VALUE.test(code) ? code : null;
}

export interface CampaignCounts {
  /** distinct conversations attributed to the campaign in the window */
  leads: number;
  /** distinct mirror patients of `appointment_ids` */
  booked: number;
  /** the appointments that count for the campaign, booked in the window */
  appointment_ids: string[];
}

/**
 * Each campaign's leads and booked patients for attributions made, and bookings made, in [from, to). Every campaign
 * gets an entry. Campaigns need only their id and final URL.
 */
export function bookedByCampaign(db: Db, campaigns: readonly Pick<AdCampaign, 'id' | 'final_url'>[], from: Date, to: Date): Map<string, CampaignCounts> {
  const owner = new Map<string, string>();
  for (const c of campaigns) {
    if (!owner.has(c.id)) owner.set(c.id, c.id);
    const code = campaignCode(c.final_url);
    if (code !== null && !owner.has(code)) owner.set(code, c.id);
  }
  const out = new Map<string, CampaignCounts>(campaigns.map((c) => [c.id, { leads: 0, booked: 0, appointment_ids: [] }]));
  const window = { from: from.toISOString(), to: to.toISOString() };

  const leads = db
    .prepare(
      `SELECT DISTINCT utm_campaign, conversation_id FROM attributions
        WHERE utm_campaign IS NOT NULL AND conversation_id IS NOT NULL
          AND julianday(created_at) >= julianday(:from) AND julianday(created_at) < julianday(:to)`,
    )
    .all(window) as { utm_campaign: string; conversation_id: number }[];
  const conversations = new Map<string, Set<number>>();
  for (const l of leads) {
    const id = owner.get(l.utm_campaign);
    if (id === undefined) continue;
    let set = conversations.get(id);
    if (!set) conversations.set(id, (set = new Set()));
    set.add(l.conversation_id);
  }

  // Every attribution that could book in the window, with its booking; per appointment the latest one at or before the
  // booking wins; then the mirror decides whether the appointment still stands.
  const won = db
    .prepare(
      `WITH t AS (
         SELECT a.id, a.source, a.ref, a.utm_campaign, a.created_at,
                (SELECT e.id FROM conversation_events e
                  WHERE a.source != 'booking' AND e.conversation_id = a.conversation_id AND e.type = 'visit_booked'
                    AND COALESCE(json_extract(e.detail, '$.rescheduled'), 0) = 0
                    AND julianday(e.at) >= julianday(a.created_at) AND julianday(e.at) <= julianday(a.created_at) + :days
                  ORDER BY julianday(e.at), e.id LIMIT 1) AS event_id
           FROM attributions a
          WHERE julianday(a.created_at) < julianday(:to) AND julianday(a.created_at) >= julianday(:from) - :days - 1
       ),
       b AS (
         SELECT t.id, t.utm_campaign, t.created_at,
                CASE WHEN t.source = 'booking' THEN h.appointment_id ELSE json_extract(e.detail, '$.appointment_id') END AS appointment_id,
                CASE WHEN t.source = 'booking' THEN h.closed_at ELSE e.at END AS booked_at
           FROM t
           LEFT JOIN booking_holds h ON t.source = 'booking' AND h.id = CAST(t.ref AS INTEGER) AND h.state = 'booked'
           LEFT JOIN conversation_events e ON e.id = t.event_id
       ),
       ranked AS (
         SELECT b.*, ROW_NUMBER() OVER (PARTITION BY b.appointment_id ORDER BY julianday(b.created_at) DESC, b.id DESC) AS rn
           FROM b
          WHERE b.appointment_id IS NOT NULL AND b.booked_at IS NOT NULL AND julianday(b.created_at) <= julianday(b.booked_at)
       )
       SELECT r.utm_campaign, r.appointment_id, ap.patient_id
         FROM ranked r
         JOIN crm_appointments ap ON ap.id = r.appointment_id AND ap.status IN ('scheduled', 'confirmed', 'completed')
        WHERE r.rn = 1 AND julianday(r.booked_at) >= julianday(:from) AND julianday(r.booked_at) < julianday(:to)
        ORDER BY r.appointment_id`,
    )
    .all({ ...window, days: BOOKING_DAYS }) as { utm_campaign: string; appointment_id: string; patient_id: string }[];
  const patients = new Map<string, Set<string>>();
  for (const w of won) {
    const id = owner.get(w.utm_campaign);
    const counts = id === undefined ? undefined : out.get(id);
    if (id === undefined || !counts) continue;
    counts.appointment_ids.push(w.appointment_id);
    let set = patients.get(id);
    if (!set) patients.set(id, (set = new Set()));
    set.add(w.patient_id);
  }
  for (const [id, counts] of out) {
    counts.leads = conversations.get(id)?.size ?? 0;
    counts.booked = patients.get(id)?.size ?? 0;
  }
  return out;
}
