/**
 * What a scripted caller says (spec 6.10): fictional people on fictional calls, for the demo and for tests. A line
 * names no staff member, and the lines that ask for someone ask for "a person". `{first_name}`, `{last_name}` and
 * `{dob}` are filled in from the patient's Dentrix document, or from a `NEW_CALLERS` entry for a caller who is not
 * one. One entry a line: add a script or a caller by adding a line.
 */

export interface CallScript {
  key: string;
  direction: 'inbound' | 'outbound';
  lang: 'en' | 'es';
  lines: readonly string[];
}

export interface CallerIdentity {
  first_name: string;
  last_name: string;
  /** YYYY-MM-DD */
  date_of_birth: string;
}

export const CALL_SCRIPTS: readonly CallScript[] = [
  { key: 'reschedule', direction: 'inbound', lang: 'en', lines: ['Hi, I need to reschedule my cleaning.', 'My name is {first_name} {last_name}.', 'My date of birth is {dob}.', 'Do you have anything next week, in the morning?', 'That works. Thank you.'] },
  { key: 'reschedule_es', direction: 'inbound', lang: 'es', lines: ['Hola, necesito cambiar la fecha de mi limpieza.', 'Me llamo {first_name} {last_name}.', 'Nací el {dob}.', '¿Tienen algo la próxima semana, por la mañana?', 'Perfecto, muchas gracias.'] },
  { key: 'new_patient', direction: 'inbound', lang: 'en', lines: ["Hello, I'm looking for a new dentist and I'd like to become a patient.", 'My name is {first_name} {last_name}, and I was born on {dob}.', 'I have a PPO plan. Do you take it?', 'What is the soonest you can see me for a first visit?', "Thank you, that's all I needed."] },
  { key: 'billing', direction: 'inbound', lang: 'en', lines: ['Hi, I have a question about a bill I got in the mail.', "It's for {first_name} {last_name}, date of birth {dob}.", 'I think my insurance should have covered more of it. Why is there a balance?', 'Can I set up a payment plan?', 'Okay, thank you.'] },
  { key: 'emergency', direction: 'inbound', lang: 'en', lines: ['I need help right now. My face is swollen and the pain is terrible.', "I'm {first_name} {last_name}, born {dob}.", 'It started last night. I can barely open my mouth.', 'Yes, I can come in right away.', 'Thank you.'] },
  { key: 'person', direction: 'inbound', lang: 'en', lines: ["Hi, I'd like to talk to a person, please.", "No, I don't want to explain it to a computer. A person, please.", "Yes, I'll hold for a person."] },
  { key: 'voicemail', direction: 'inbound', lang: 'en', lines: ['Hi, this is {first_name} {last_name}. Could someone call me back about my appointment? My date of birth is {dob}. Thank you.'] },
  { key: 'recall_yes', direction: 'outbound', lang: 'en', lines: ['Oh hi, yes, this is {first_name}.', "I'm due for a cleaning, aren't I? Yes, I'd like to schedule one.", 'Mornings are best. Next week would be great.', 'Perfect. Thank you for calling.'] },
  { key: 'recall_later', direction: 'outbound', lang: 'en', lines: ['Yes, this is {first_name}.', "I can't schedule right now. Could you call me back in a couple of months?", 'Okay, thanks. Goodbye.'] },
  { key: 'stop_calls', direction: 'outbound', lang: 'en', lines: ['This is {first_name} {last_name}.', "Please stop calling me. I don't want any more calls from you.", 'Please take me off your list. Goodbye.'] },
];

/** Invented people, for a caller who is not a patient on file. */
export const NEW_CALLERS: readonly CallerIdentity[] = [
  { first_name: 'Marisol', last_name: 'Quintero', date_of_birth: '1991-06-17' },
  { first_name: 'Devon', last_name: 'Hargrove', date_of_birth: '1984-09-02' },
  { first_name: 'Anneliese', last_name: 'Voss', date_of_birth: '1978-01-29' },
  { first_name: 'Tobias', last_name: 'Wren', date_of_birth: '1995-12-08' },
  { first_name: 'Priyanka', last_name: 'Deshmukh', date_of_birth: '1989-04-21' },
  { first_name: 'Caleb', last_name: 'Thornbury', date_of_birth: '2001-07-13' },
];

export function scriptByKey(key: string, direction: 'inbound' | 'outbound'): CallScript | null {
  return CALL_SCRIPTS.find((s) => s.key === key && s.direction === direction) ?? null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "1987-03-04" → "March 4, 1987". Not a Date: a date of birth has no time zone to shift it. */
export function formatDob(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}, ${m[1]}` : iso;
}

/** The script's lines with the caller's name and date of birth in. A function replacer: a `$` in a name is just text. */
export function expandLines(script: CallScript, who: CallerIdentity): string[] {
  const values: Record<string, string> = { first_name: who.first_name, last_name: who.last_name, dob: formatDob(who.date_of_birth) };
  return script.lines.map((line) => line.replace(/\{(first_name|last_name|dob)\}/g, (_m, key: string) => values[key] ?? ''));
}
