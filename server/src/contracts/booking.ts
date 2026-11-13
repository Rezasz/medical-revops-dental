// Online booking, lead forms and live-chat triggers (FD-69, spec §6.9 "Booking & forms", §11.1 "held 10 minutes,
// confirmed by reply YES"). Anyone may pick a time on the practice's site: we hold it for 10 minutes in our own table
// and text the number given; a YES from that number books it into Dentrix. Nothing the public API answers ever says
// whether a person or a number is known (D17). Routes are added part by part: BOOKING_ROUTES lists the ones that exist.

import type { AppointmentType } from '../integrations/contracts/pms.js';
import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';
import type { Attribution } from './site.js';

/** The visit types a person may book online (D7); every other type needs a treatment plan first. */
export const ONLINE_BOOKABLE = ['prophy', 'new_patient_exam', 'emergency', 'consult'] as const satisfies readonly AppointmentType[];
export type OnlineBookable = (typeof ONLINE_BOOKABLE)[number];

/** What a hold's status reads as on the public page: never booked or not, matched or not. */
export type HoldPublicState = 'waiting' | 'done' | 'expired';

export interface BookableType {
  type: AppointmentType;
  label: string;
  minutes: number;
  emergency: boolean;
}

export interface PublicSlot {
  slot_token: string;
  /** FD-29's whenLabel: the day and time, no provider */
  label: string;
  date: LocalDate;
}

export interface HoldRequest {
  slot_token: string;
  first_name: string;
  last_name: string;
  date_of_birth: LocalDate;
  phone: string;
  email?: string;
  consent: true;
  /** the page key the booking started on */
  page?: string;
  /** honeypot: must be empty */
  website?: string;
  utm?: Attribution;
}

export const FORM_FIELDS = ['first_name', 'last_name', 'phone', 'email', 'message', 'insurance_carrier', 'preferred_time', 'new_patient'] as const;
export type FormField = (typeof FORM_FIELDS)[number];

export interface SiteForm {
  id: number;
  key: string;
  name: string;
  fields: { field: FormField; required: boolean }[];
  team: { key: string; name: string };
  reply: 'assistant' | 'team';
  first_text: string;
  enabled: boolean;
  submissions_30d: number;
}

export interface SubmissionView {
  id: number;
  form: string;
  display_name: string;
  at: IsoTime;
  status: 'texted' | 'booked' | 'with_team' | 'blocked' | 'pending' | 'failed';
  team: string | null;
  conversation_id: number | null;
}

export interface ChatTrigger {
  id: number;
  name: string;
  page: { id: number; path: string } | null;
  message: string;
  delay_seconds: number;
  hours: 'any' | 'office';
  enabled: boolean;
  started_month: number;
  booked_month: number;
}

export type ChatTriggerInput = Omit<ChatTrigger, 'id' | 'page' | 'started_month' | 'booked_month'> & { page_id: number | null };

export interface BookingApi {
  'GET /api/public/booking/types': { res: { types: BookableType[]; phone: string; fictional: boolean } };
  'POST /api/public/booking/slots': { body: { type: AppointmentType; from?: LocalDate }; res: { slots: PublicSlot[] } };
  'POST /api/public/booking/holds': { body: HoldRequest; res: { hold: string; expires_at: IsoTime; masked_phone: string } };
  'GET /api/public/booking/holds/:hold': { params: { hold: string }; res: { state: HoldPublicState; label: string } };
  'GET /api/public/forms/:key': { params: { key: string }; res: { name: string; fields: SiteForm['fields']; form_token: string; consent_text: string } };
  'POST /api/public/forms/:key': {
    params: { key: string };
    body: Partial<Record<FormField, string>> & { form_token: string; consent?: boolean; website?: string; page?: string; utm?: Attribution };
    res: { ok: true };
  };
  'GET /api/booking/settings': {
    res: {
      types: (BookableType & { self_bookable: boolean; bookable_online: boolean; note: string | null })[];
      embed_snippet: string;
      embed_origins: string[];
      holds_30d: { booked: number; expired: number };
    };
  };
  'PUT /api/booking/embed-origins': { body: { origins: string[] }; res: { origins: string[] } };
  'GET /api/forms': { res: { forms: SiteForm[] } };
  'POST /api/forms': { body: Omit<SiteForm, 'id' | 'team' | 'enabled' | 'submissions_30d'> & { team_key: string }; res: { form: SiteForm } };
  'PUT /api/forms/:id': {
    params: { id: string };
    body: Omit<SiteForm, 'id' | 'key' | 'team' | 'enabled' | 'submissions_30d'> & { team_key: string };
    res: { form: SiteForm };
  };
  'POST /api/forms/:id/status': { params: { id: string }; body: { enabled: boolean }; res: { form: SiteForm } };
  'GET /api/forms/submissions': { res: { submissions: SubmissionView[] } };
  'GET /api/chat-triggers': { res: { triggers: ChatTrigger[] } };
  'POST /api/chat-triggers': { body: ChatTriggerInput; res: { trigger: ChatTrigger } };
  'PUT /api/chat-triggers/:id': { params: { id: string }; body: ChatTriggerInput; res: { trigger: ChatTrigger } };
  'POST /api/chat-triggers/:id/status': { params: { id: string }; body: { enabled: boolean }; res: { trigger: ChatTrigger } };
  'DELETE /api/chat-triggers/:id': { params: { id: string }; res: { ok: true } };
}

export const BOOKING_ROUTES = [
  'GET /api/public/booking/types',
  'POST /api/public/booking/slots',
  'POST /api/public/booking/holds',
  'GET /api/public/booking/holds/:hold',
  'GET /api/public/forms/:key',
  'POST /api/public/forms/:key',
  'GET /api/booking/settings',
  'PUT /api/booking/embed-origins',
  'GET /api/forms',
  'POST /api/forms',
  'PUT /api/forms/:id',
  'POST /api/forms/:id/status',
  'GET /api/forms/submissions',
  'GET /api/chat-triggers',
  'POST /api/chat-triggers',
  'PUT /api/chat-triggers/:id',
  'POST /api/chat-triggers/:id/status',
  'DELETE /api/chat-triggers/:id',
] as const satisfies readonly (keyof BookingApi)[];
