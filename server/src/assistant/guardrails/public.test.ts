import { describe, expect, it } from 'vitest';
import { replyTemplate } from '../../reputation/draft.js';
import { checkPublicText, greetNameOf, PUBLIC_CHECK_LABELS, type PublicRule } from './public.js';

const none = { staffNames: [] as string[], greetName: null };
const keysOf = (text: string, ctx: { staffNames: readonly string[]; greetName: string | null } = none): PublicRule[] => [
  ...new Set(checkPublicText(text, ctx).map((h) => h.key)),
];

describe('the public reply check', () => {
  it('each rule catches its phrases in English and Spanish', () => {
    const table: [string, PublicRule][] = [
      ['Thanks for coming in for your visit!', 'patient_relationship'],
      ['We hope your appointment went well.', 'patient_relationship'],
      ["Glad your child's checkup was easy.", 'patient_relationship'],
      ['Welcome back anytime.', 'patient_relationship'],
      ['We loved having you as a patient.', 'patient_relationship'],
      ['You are our patient and we care.', 'patient_relationship'],
      ['We saw you smiling.', 'patient_relationship'],
      ['Gracias por su visita.', 'patient_relationship'],
      ['Nos alegra que lo atendimos bien.', 'patient_relationship'],
      ['Your crown looks great.', 'treatment'],
      ['Glad the crowns fit well.', 'treatment'],
      ['The root canal went smoothly.', 'treatment'],
      ['Wisdom teeth can be tough.', 'treatment'],
      ['Enjoy the Invisalign journey.', 'treatment'],
      ['The X-ray was quick.', 'treatment'],
      ['No more cavities!', 'treatment'],
      ['La limpieza fue rápida.', 'treatment'],
      ['Su extracción salió bien.', 'treatment'],
      ['Questions about your bill? Call us.', 'billing'],
      ['Your insurance should cover it.', 'billing'],
      ['We issued a refund.', 'billing'],
      ['You were charged twice.', 'billing'],
      ['Revisamos su factura.', 'billing'],
      ['Le cobramos de más.', 'billing'],
      ['It was great seeing you yesterday.', 'visit_time'],
      ['Thanks for coming in this morning.', 'visit_time'],
      ['See you on Tuesday.', 'visit_time'],
      ['Thanks for visiting on March 3rd.', 'visit_time'],
      ['Your 10:30 slot is saved.', 'visit_time'],
      ['We open at 9am.', 'visit_time'],
      ['Nos vemos el lunes.', 'visit_time'],
      ['Gracias por venir el 3 de marzo.', 'visit_time'],
      ['Gracias por venir ayer.', 'visit_time'],
    ];
    for (const [text, key] of table) expect(keysOf(text), text).toContain(key);
    // A staff member's or a provider's name, of 3 letters or more, in any case and accent.
    const staff = { staffNames: ['Quillon', 'Brembly', 'José', 'Al'], greetName: null };
    expect(keysOf('Quillon will call you.', staff)).toEqual(['staff_name']);
    expect(keysOf('Ask for BREMBLY at the desk.', staff)).toEqual(['staff_name']);
    expect(keysOf('Jose says thanks.', staff)).toEqual(['staff_name']);
    expect(keysOf('Al says thanks.', staff)).toEqual([]);
    // Whole words only: a phrase inside a longer word is not a hit.
    expect(keysOf('Our patients love the crowning views from our windows.')).toEqual([]);
    // Each match is named, folded: the label says which rule, the match which words.
    expect(checkPublicText('Your CROWN and your bill.', none)).toEqual([
      { key: 'treatment', match: 'crown' },
      { key: 'billing', match: 'your bill' },
    ]);
    expect(PUBLIC_CHECK_LABELS.treatment).toBe('Mentions treatment');
    expect(PUBLIC_CHECK_LABELS.patient_relationship).toBe('Confirms they are a patient');
    expect(PUBLIC_CHECK_LABELS.amount).toBe('Mentions a price');
  });

  it('generic copy passes', () => {
    for (const text of [
      "We'd love to hear more",
      'Thank you, Jen!',
      'billing questions? call us',
      'Thank you for the kind words. We will pass them along to the team.',
      'Gracias por sus amables palabras.',
      'Please call our office manager at (602) 555-0100.',
    ]) {
      expect(checkPublicText(text, { staffNames: ['Quillon', 'Brembly'], greetName: 'Jen' }), text).toEqual([]);
    }
  });

  it('the greet name is not a staff-name hit', () => {
    const ctx = { staffNames: ['Jen', 'Brembly'], greetName: 'Jen' };
    expect(checkPublicText('Thank you, Jen!', ctx)).toEqual([]);
    expect(keysOf('Thank you, Jen! Brembly says hello.', ctx)).toEqual(['staff_name']);
    expect(keysOf('Thank you, Jen!', { staffNames: ['Jen'], greetName: null })).toEqual(['staff_name']);
    expect(greetNameOf('Jen R.')).toBe('Jen');
    expect(greetNameOf('  María   G ')).toBe('María');
    for (const author of ['J. R.', 'A', '', 'Mr.Smith', 'Abcdefghijklmnopqrstu', '42 Fan']) expect(greetNameOf(author), author).toBeNull();
  });

  it('the three templates pass for every band', () => {
    const phone = '(602) 555-0100';
    for (const rating of [1, 2, 3, 4, 5]) {
      for (const greet of ['Jen', null]) {
        const text = replyTemplate(rating, greet, phone);
        expect(text.length, `${rating}${greet}`).toBeGreaterThan(20);
        expect(checkPublicText(text, { staffNames: ['Jen'], greetName: greet }), text).toEqual([]);
      }
    }
    expect(replyTemplate(5, 'Jen', phone)).toBe("Thank you, Jen for taking the time to share this. We're so glad to hear it, and we'll pass your kind words along to the team.");
    expect(replyTemplate(3, null, phone)).toBe("Thank you for the feedback. We'd welcome the chance to hear more — please call us at (602) 555-0100.");
    expect(replyTemplate(1, 'Jen', phone)).toBe(
      'Thank you, Jen for letting us know. We take every concern seriously and would like to talk with you directly. Please call our office manager at (602) 555-0100.',
    );
  });

  it('a phrase in single quotes, a multi-word phrase in the plural, and a multi-word staff name are hits', () => {
    const staff = { staffNames: ['Odo', 'Van Buren', 'De La Cruz'], greetName: null };
    const table: [string, PublicRule][] = [
      ['We hope ‘your visit’ felt easy.', 'patient_relationship'],
      ["Glad 'your visit' went well.", 'patient_relationship'],
      ['Hope the ‘crown’ feels right.', 'treatment'],
      ["About 'your bill': call us.", 'billing'],
      ['Lovely seeing you ‘yesterday’.', 'visit_time'],
      ['‘Odo’ says thanks.', 'staff_name'],
      ['Thanks for all your visits.', 'patient_relationship'],
      ['We value your appointments.', 'patient_relationship'],
      ['Questions about your bills? Call us.', 'billing'],
      ['Glad the root canals went well.', 'treatment'],
      ['Van Buren will call you.', 'staff_name'],
      ['De La Cruz says hello.', 'staff_name'],
    ];
    const missed = table.filter(([text, key]) => !keysOf(text, staff).includes(key)).map(([text]) => text);
    expect(missed).toEqual([]);
  });

  it('an apostrophe inside a word behaves as before; a quote mark that opens a word does not hide it', () => {
    // In a word: "Brien" is not looked for inside "O'Brien", a name with its apostrophe is, and a possessive still hits.
    expect(keysOf("O'Brien says thanks.", { staffNames: ['Brien'], greetName: null })).toEqual([]);
    expect(keysOf('O’Brien says thanks.', { staffNames: ['Brien'], greetName: null })).toEqual([]);
    expect(keysOf('O’Brien says thanks.', { staffNames: ["O'Brien"], greetName: null })).toEqual(['staff_name']);
    expect(keysOf("Odo's team says thanks.", { staffNames: ['Odo'], greetName: null })).toEqual(['staff_name']);
    expect(keysOf('Glad your child’s checkup was easy.')).toEqual(['patient_relationship']);
    for (const text of ["We don't share details here.", 'We’d love to hear more.', "It's kind of you to write."]) expect(keysOf(text), text).toEqual([]);
    // Opening a quote: two quote marks, a quote after a bracket, and a quoted name with an apostrophe all hit.
    expect(keysOf("We hope ''your visit'' felt easy.")).toEqual(['patient_relationship']);
    expect(keysOf("Thanks (‘your bill’ is settled).")).toEqual(['billing']);
    expect(keysOf('‘O’Brien’ says thanks.', { staffNames: ["O'Brien"], greetName: null })).toEqual(['staff_name']);
    expect(checkPublicText('‘Crown’ day!', none)).toEqual([{ key: 'treatment', match: 'crown' }]);
  });

  it('the plural of a multi-word phrase hits in each rule, on its last word; "our patients" stays generic', () => {
    const table: [string, PublicRule][] = [
      ['See you on Tuesdays.', 'visit_time'],
      ['About your treatments: call us.', 'patient_relationship'],
      ['The x rays were quick.', 'treatment'],
      ['Your payments are up to date.', 'billing'],
      ['Your claims are filed.', 'billing'],
      ['We issued refunds.', 'billing'],
    ];
    for (const [text, key] of table) expect(keysOf(text), text).toContain(key);
    expect(checkPublicText('Your claims are filed.', none)).toEqual([{ key: 'billing', match: 'your claims' }]);
    // The contract keeps "our patient" singular: a practice speaks of "our patients" in general copy.
    expect(keysOf('Our patients love the view.')).toEqual([]);
  });

  it('a staff name with a space hits as a word-run, at a sentence start and inside it', () => {
    const staff = { staffNames: ['Mary Ann', 'Van Buren', 'De La Cruz'], greetName: null };
    expect(checkPublicText('Mary Ann will call you.', staff)).toEqual([{ key: 'staff_name', match: 'mary ann' }]);
    expect(checkPublicText('Please ask for MARY  ANN at the desk.', staff)).toEqual([{ key: 'staff_name', match: 'mary ann' }]);
    expect(keysOf('Thanks from the Van Buren team.', staff)).toEqual(['staff_name']);
    expect(keysOf('Ask for de la cruz.', staff)).toEqual(['staff_name']);
    // A word-run, not a part of one: neither word alone, nor the run inside a longer word.
    expect(keysOf('Mary will call you. Ann says hi.', staff)).toEqual([]);
    expect(keysOf('Thanks from the Vanburen team.', staff)).toEqual([]);
    // Two letters is still too short, spaces not counted.
    expect(keysOf('A B says hi.', { staffNames: ['A B'], greetName: null })).toEqual([]);
  });

  // FD-70 re-review 1, F1 (still open): an `it` block for server/src/assistant/guardrails/public.test.ts, inside its
  // describe. It uses that file's `keysOf` and `PublicRule`. Spanish plural possessives and plural object pronouns, and a
  // staff name with a dot, are hits; "nuestros pacientes" stays generic, as "our patients" does.
  it('a Spanish plural of a listed phrase and a staff name with a dot are hits; "nuestros pacientes" stays generic', () => {
    const staff = { staffNames: ['St. John', 'Odo'], greetName: null };
    const table: [string, PublicRule][] = [
      ['Gracias por sus citas.', 'patient_relationship'],
      ['Gracias por sus visitas.', 'patient_relationship'],
      ['Sus tratamientos van bien.', 'patient_relationship'],
      ['Los atendimos con gusto.', 'patient_relationship'],
      ['Las atendimos con gusto.', 'patient_relationship'],
      ['Revisamos sus facturas.', 'billing'],
      ['Sus saldos están en cero.', 'billing'],
      ['Sus seguros cubren eso.', 'billing'],
      ['Sus pagos están al día.', 'billing'],
      ['St. John will call you.', 'staff_name'],
      ['Ask for St John at the desk.', 'staff_name'],
    ];
    const missed = table.filter(([text, key]) => !keysOf(text, staff).includes(key)).map(([text]) => text);
    expect(missed).toEqual([]);
    expect(keysOf('Nuestros pacientes nos importan.', staff)).toEqual([]);
    expect(keysOf('Our patients love the view.', staff)).toEqual([]);
  });

  it('generic Spanish plural copy and a dotted word that is not a staff name pass', () => {
    const staff = { staffNames: ['St. John', 'Odo'], greetName: null };
    for (const text of [
      'Nuestros pacientes nos importan.',
      'Nuestras pacientes y sus familias nos importan.',
      'Valoramos sus comentarios y sus amables palabras.',
      'Los esperamos con gusto; las puertas están abiertas.',
      // "les" alone is not "les cobramos".
      'Les agradecemos su reseña.',
      // "las semanas" without "pasadas" is not "las semanas pasadas".
      'Abrimos todas las semanas.',
      // A listed phrase's plural inside a longer word is not a hit.
      'Gracias a sus visitantes.',
      // Half a dotted name, the name inside a longer word, and other dotted words.
      'Thanks, John!',
      'Find us on St. Mary Street.',
      'St. Johnson says thanks.',
      'We read every review, e.g. yours, at atlanticdental.com.',
    ]) {
      expect(checkPublicText(text, staff), text).toEqual([]);
    }
  });

  it('any character in a staff name other than a letter, digit, apostrophe or hyphen is a gap in its word-run', () => {
    const staff = { staffNames: ['St. John', 'Smith, Jr.', 'J.R.'], greetName: null };
    const table: [string, string][] = [
      ['ST.JOHN says hi.', 'st.john'],
      ['Ask St . John.', 'st . john'],
      ["St. John's team says hi.", 'st. john'],
    ];
    for (const [text, match] of table) expect(checkPublicText(text, staff), text).toEqual([{ key: 'staff_name', match }]);
    expect(keysOf('Smith, Jr. will call you.', staff)).toEqual(['staff_name']);
    expect(keysOf('Smith Jr will call you.', staff)).toEqual(['staff_name']);
    // "J.R." is two letters once its dots are gaps: too short, as before.
    expect(keysOf('J.R. says hi.', staff)).toEqual([]);
  });

  it('each listed su, lo, la and le phrase hits in its full plural, accented or not; the singular still hits', () => {
    // PM consult 47: the lead word plural, each noun or adjective after it plural (+s, +es, z to ces), a verb unchanged.
    const table: [string, PublicRule][] = [
      ['sus citas', 'patient_relationship'],
      ['sus visitas', 'patient_relationship'],
      ['sus tratamientos', 'patient_relationship'],
      ['los atendimos', 'patient_relationship'],
      ['las atendimos', 'patient_relationship'],
      ['sus facturas', 'billing'],
      ['sus saldos', 'billing'],
      ['sus seguros', 'billing'],
      ['sus pagos', 'billing'],
      ['les cobramos', 'billing'],
      ['las semanas pasadas', 'visit_time'],
      ['las ultimas veces', 'visit_time'],
    ];
    const ACUTE: Record<string, string> = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú' };
    const accented = (s: string): string => s.replace(/[aeiou]/g, (v) => ACUTE[v] ?? v);
    for (const [form, key] of table) {
      for (const text of [`Gracias: ${form}.`, `Gracias: ${accented(form)}.`, `GRACIAS: ${form.toUpperCase()}.`]) {
        expect(checkPublicText(text, none), text).toEqual([{ key, match: form }]);
      }
    }
    expect(checkPublicText('Las últimas veces fue rápido.', none)).toEqual([{ key: 'visit_time', match: 'las ultimas veces' }]);
    expect(checkPublicText('La última vez fue rápido.', none)).toEqual([{ key: 'visit_time', match: 'la ultima vez' }]);
    expect(checkPublicText('Le cobramos de más.', none)).toEqual([{ key: 'billing', match: 'le cobramos' }]);
  });
});
