// The practice: its time zone, contact details and opening hours. No routes yet (the settings screen is FD-40).

import type { LocalDate, LocalTime, Weekday } from '../lib/time.js';

/** One practice, in Arizona, for this build: fixed per install and shared by the server and the web app. */
export const PRACTICE_TIME_ZONE = 'America/Phoenix';

/** `close` is exclusive: a practice closing at 16:30 is closed at 16:30. */
export interface OpeningHours {
  open: LocalTime;
  close: LocalTime;
}

export interface PracticeProfile {
  name: string;
  /** E.164 */
  phone: string;
  email: string;
  /** null: the app's own site */
  website: string | null;
  address: { line1: string; city: string; state: string; zip: string };
  /** null: closed that weekday */
  hours: Record<Weekday, OpeningHours | null>;
  /** whole days the practice is closed, in the practice's time zone */
  holidays: LocalDate[];
}
