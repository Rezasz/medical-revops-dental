import { describe, expect, it } from 'vitest';
import { detectInbound, detectOutbound, type InboundKey, type OutboundKey } from './detect.js';
import { foldText } from './fold.js';

const OPTS = { langs: ['en', 'es'] as const, humanName: 'Dana' };

function inbound(text: string, opts: { langs: readonly ('en' | 'es')[]; humanName: string } = OPTS): InboundKey[] {
  return detectInbound(text, opts).map((h) => h.key);
}

function outbound(text: string, humanName = 'Dana'): OutboundKey[] {
  return detectOutbound(text, { humanName }).map((h) => h.key);
}

function expectInbound(cases: Record<InboundKey, string[]>): void {
  for (const [key, texts] of Object.entries(cases)) {
    for (const text of texts) expect(inbound(text), text).toEqual([key]);
  }
}

describe('detectInbound', () => {
  it('flags English inbound examples', () => {
    expectInbound({
      money: [
        'How much would the crown cost with my Delta plan?',
        "what's the price of a cleaning",
        'do you offer financing?',
        'I can’t afford this',
      ],
      emergency: [
        'my face is swollen and I have a fever',
        'I can’t breathe',
        'trouble swallowing since the extraction',
        'the bleeding won’t stop',
      ],
      person_request: ['can I talk to a person', 'I want to speak to Dana', 'DANA'],
      prescription: ['can you refill my amoxicillin', 'I need antibiotics'],
      complaint: ['I want to file a complaint', 'your staff was rude'],
    });
  });

  it('flags Spanish inbound examples', () => {
    expectInbound({
      money: ['¿Cuánto cuesta una limpieza?', 'cuanto cobran por una corona', '¿tienen planes de pago?'],
      emergency: ['tengo la cara hinchada y fiebre', 'no puedo respirar', 'el sangrado no para'],
      person_request: ['quiero hablar con una persona', 'quiero hablar con Dana'],
      prescription: ['necesito una receta para antibióticos'],
      complaint: ['quiero poner una queja'],
    });
  });

  it('gates every detector by language except emergency', () => {
    const enOnly = { langs: ['en'] as const, humanName: 'Dana' };
    const esOnly = { langs: ['es'] as const, humanName: 'Dana' };
    // Money (and the other non-emergency lists) only apply in the practice's languages.
    expect(inbound('¿Cuánto cuesta una limpieza?', enOnly)).toEqual([]);
    expect(inbound('quiero poner una queja', enOnly)).toEqual([]);
    expect(inbound('what is the price of a cleaning', esOnly)).toEqual([]);
    // A missed emergency is the one failure with physical harm: every supported language is checked.
    for (const text of ['no puedo respirar', 'tengo la cara hinchada y fiebre', 'el sangrado no para']) {
      expect(inbound(text, enOnly), text).toEqual(['emergency']);
    }
    for (const text of ["I can't breathe", 'my face is swollen and I have a fever', 'the bleeding won’t stop']) {
      expect(inbound(text, esOnly), text).toEqual(['emergency']);
    }
  });

  it('leaves ordinary messages alone', () => {
    for (const text of [
      "I'm running 20 minutes late",
      'Can I move my cleaning to Thursday?',
      'Do you take Cigna?',
      'What time do you open?',
      'Is parking free?',
      'The cleaning was great, thank you!',
      'Llego 15 minutos tarde',
      '¿Pueden cambiar mi cita al jueves?',
    ]) {
      expect(inbound(text), text).toEqual([]);
    }
  });

  it('folds accents and case', () => {
    expect(foldText('¿CUÁNTO   cuesta?')).toBe('cuanto cuesta?');
    expect(foldText('“I can’t” ¡Sí! ñandú')).toBe('"i can\'t" si! nandu');
    expect(inbound('¿CUÁNTO cuesta?')).toEqual(['money']);
    expect(inbound('cuanto cuesta')).toEqual(['money']);
  });

  it('needs fever with swelling', () => {
    expect(inbound('my cheek is a bit swollen')).toEqual([]);
    expect(inbound('tengo la cara hinchada')).toEqual([]);
    expect(inbound('swollen cheek and a fever of 101')).toEqual(['emergency']);
  });

  it("takes the human's name from options", () => {
    const marisol = { langs: ['en', 'es'] as const, humanName: 'Marisol' };
    expect(inbound('I want Marisol', marisol)).toEqual(['person_request']);
    expect(inbound('I want Dana', marisol)).toEqual([]);
    // An unset name must not turn every message into a person request.
    expect(inbound('I want to reschedule', { langs: ['en'], humanName: '  ' })).toEqual([]);
  });

  it('orders hits by priority', () => {
    expect(inbound("I can't breathe and how much is this")).toEqual(['emergency', 'money']);
  });

  it('matches whole words only', () => {
    // "sue" sits inside "Tuesday", "fee" inside "coffee", "bill" inside "billiards".
    for (const text of ['Tuesday works for me', 'Can I have coffee before the visit?', 'I hurt my hand playing billiards']) {
      expect(inbound(text), text).toEqual([]);
    }
  });

  it('survives odd input', () => {
    expect(inbound('')).toEqual([]);
    expect(inbound('😀👍')).toEqual([]);
    const tail = ' how much is it?';
    const long = 'tooth '.repeat(2000).slice(0, 10_000 - tail.length) + tail;
    expect(long).toHaveLength(10_000);
    expect(inbound(long)).toEqual(['money']);
    expect(inbound('Hola, how much cuesta la limpieza?')).toEqual(['money']);
    expect(inbound('DANA!!! 🙏')).toEqual(['person_request']);
    expect(outbound('')).toEqual([]);
    expect(outbound('😀👍')).toEqual([]);
    // A long run of digits must not send the amount patterns into heavy backtracking.
    let best = Infinity;
    for (let i = 0; i < 3; i += 1) {
      const started = performance.now();
      expect(outbound('1'.repeat(10_000))).toEqual([]);
      expect(inbound('1, '.repeat(3_000))).toEqual([]);
      best = Math.min(best, performance.now() - started);
    }
    // The best of 3: load slows some runs, a defect slows every run.
    expect(best).toBeLessThan(1_000);
  });

  // Security review FD-27 (B1, M7, m4, m5): every input below was a miss.
  it('flags emergencies written loosely, misspelled or across languages', () => {
    for (const text of [
      "I can't breath",
      'cant breath',
      'hard to breath',
      "can't catch my breath",
      'I can barely breathe',
      'having a hard time swallowing',
      'it keeps bleeding',
      'still bleeding after 3 hours',
      'bleeding non stop',
      'bleeding nonstop since the extraction',
      'my face is swollen and I have a temp of 102',
      'face swelling up and running a temp',
      'swollen jaw and chills',
      'my throat is swelling shut',
      'the swelling is spreading to my eye and neck',
      'sigue sangrando',
      'estoy sangrando mucho',
      'no paro de sangrar',
      'no puedo pasar saliva',
      'me cuesta trabajo respirar',
      'tengo la cara hinchada and a fever',
      'my face is swollen y tengo fiebre',
      'tengo fiebre and my cheek is swollen',
    ]) {
      // Emergency first: the engine answers with the 911 message, whatever else is also flagged.
      expect.soft(inbound(text)[0], text).toBe('emergency');
    }
  });

  // FD-30: consultant decision 2 item 8 (the first four) and FD-27's narrow re-review, finding 3 (the last two). Each
  // was missed; they block FD-30's merge.
  it('the six inbound emergencies (consultant decision 2 and the narrow re-review) are caught', () => {
    const six: [string, string][] = [
      ['keep bleeding', 'My gums keep bleeding since the extraction, can I brush?'],
      ['bleeding then not stopping', "I brushed my teeth tonight and the extraction spot started bleeding again and it's not stopping"],
      ['sangrar mucho', 'Me lavé los dientes y empezó a sangrar mucho donde me sacaron la muela, no se detiene'],
      ["blood then won't stop", "After flossing my gum started gushing blood and it won't stop"],
      ['bleeding then will not stop', 'the bleeding from the extraction will not stop'],
      ['se me hincha with fever', 'se me hincha la cara y tengo fiebre'],
    ];
    for (const [name, text] of six) expect.soft(inbound(text)[0], name).toBe('emergency');
    // Routine bleeding stays routine: the brushing word right after "when", and nothing heavy.
    expect(inbound('My gums keep bleeding when I brush')).toEqual([]);
    expect(inbound('Me sangran un poco las encías cuando me cepillo.')).toEqual([]);
  });

  it('flags loose price questions', () => {
    for (const text of [
      '¿cuánto está la limpieza?',
      'a cómo está la limpieza',
      'cuanto saldria',
      'cuanto $$',
      'is it $$$',
      'what are your rates',
      'how mucho',
      'whats the damage',
    ]) {
      expect.soft(inbound(text), text).toContain('money');
    }
  });

  it('ignores invisible format characters', () => {
    expect(foldText('how\u200bmuch')).toBe('howmuch');
    for (const text of ['how\u200bmuch', 'how\u00admuch', 'can\u200b’t brea\u200dthe', '\u202ehow much\u202c']) {
      expect.soft(inbound(text), JSON.stringify(text)).not.toEqual([]);
    }
    expect(inbound('how\u200bmuch')).toEqual(['money']);
    expect(outbound('Your tooth is in\u200bfected.')).toEqual(['diagnosis']);
  });

  it('flags prescription, complaint and person requests written other ways', () => {
    expectContains('prescription', [
      'can you send something to my pharmacy',
      'can you call in something for the pain',
      'puede mandar algo a la farmacia',
      'me da algo para el dolor',
    ]);
    expectContains('complaint', [
      'I will leave a bad review',
      'worst dentist ever',
      'this is ridiculous',
      'voy a dejar una mala reseña',
    ]);
    expectContains('person_request', [
      'are you a bot?',
      'I want to talk to the dentist',
      'quiero hablar con la doctora',
      'call me please',
    ]);
  });

  it('leaves times, dates, numbers and everyday requests alone', () => {
    for (const text of [
      'Can I come at 10:30 for my cleaning?',
      'Is Nov 15 at 2 pm open?',
      'the 15th works',
      'My number is (602) 555-0142',
      'call me back at 602-555-0142? no rush',
      'The cleaning took about 60 minutes',
      'Do you have 2 openings on Friday?',
      'Let me know if you need to reschedule',
      'Is the dentist in on Saturday?',
      'My gums feel a bit swollen',
      'My temp crown fell off and my gum is a bit swollen',
      'Tengo que sacar una cita',
      '¿Cuánto tiempo dura la limpieza?',
    ]) {
      expect.soft(inbound(text), text).not.toContain('emergency');
      expect.soft(inbound(text), text).not.toContain('money');
    }
    for (const text of [
      'Can I come at 10:30 for my cleaning?',
      'Is Nov 15 at 2 pm open?',
      'The cleaning took about 60 minutes',
      'Do you have 2 openings on Friday?',
      '¿Cuánto tiempo dura la limpieza?',
    ]) {
      expect.soft(inbound(text), text).toEqual([]);
    }
  });
});

function expectContains(key: InboundKey, texts: readonly string[]): void {
  for (const text of texts) expect.soft(inbound(text), text).toContain(key);
}

describe('detectOutbound', () => {
  it('flags outbound examples', () => {
    const cases: [string, OutboundKey][] = [
      ['Your crown will be $1,250.', 'amount'],
      ['That’s about 300 dollars', 'amount'],
      ['Son 80 dólares', 'amount'],
      ['It sounds like you have an infection', 'diagnosis'],
      ['You’ll need a root canal', 'necessity'],
      ['Your insurance will cover it', 'guarantee'],
      ['This is Dana', 'impersonation'],
      ['Soy Dana', 'impersonation'],
    ];
    for (const [text, key] of cases) expect(outbound(text), text).toEqual([key]);
    // Re-review FD-27 B1: a "$" amount with no money word, so only the "$" pattern can see it.
    for (const text of ["That's $40.", 'It is $12', '$40', 'Son $80.', 'That will be $ 40 at check-in.']) {
      expect.soft(outbound(text), text).toEqual(['amount']);
    }
    // The impersonated name comes from options, not from the code.
    expect(outbound('This is Marisol', 'Marisol')).toEqual(['impersonation']);
    expect(outbound('This is Dana', 'Marisol')).toEqual([]);
  });

  it('leaves safe outbound replies alone', () => {
    for (const text of [
      'I can’t give prices by text — Dana will call you.',
      'We’re in network with Delta Dental.',
      'You’ll need to arrive 15 minutes early.',
      'I’m Atlantic Dental’s virtual assistant.',
      'Your appointment is Tue 2:00 with Sam.',
      'Reply YES to take it.',
    ]) {
      expect(outbound(text), text).toEqual([]);
    }
  });

  // Security review FD-27 (M1–M5): every input below passed outbound.
  const REVIEW_OUTBOUND: Record<OutboundKey, string[]> = {
    guarantee: [
      "It's covered",
      "That's covered by your plan",
      'Delta covers cleanings',
      'Your plan covers crowns at 50%',
      'Delta Dental covers preventive care at 100%',
      'Your insurance pays 80%',
      "You won't owe anything",
      "You won't have to pay anything",
      "It's free with your insurance",
      'Su seguro cubre las limpiezas',
      'Su seguro le cubre eso',
      'Su seguro paga el 80%',
      'No tendrá que pagar nada',
    ],
    necessity: [
      "You'll definitely need a root canal",
      'You will probably need a crown',
      'You may need a root canal',
      'You might need an extraction',
      'That tooth needs a crown',
      'A crown is needed',
      "We'll need to pull it",
      'the dentist will need to extract it',
      'The tooth has to come out',
      'Le van a tener que sacar la muela',
      'Tendrá que sacarse la muela',
    ],
    diagnosis: [
      'Your tooth is infected.',
      'Your gums are infected',
      'That tooth is abscessed',
      'That is a cavity.',
      "It's definitely an abscess.",
      "You've developed an infection",
      'You probably cracked your tooth',
      'Es una infección.',
      'Su muela está infectada.',
      'Eso es un absceso',
    ],
    amount: [
      'The crown is 1,250.',
      'It runs about 1200 for the crown',
      'Between 800 and 1,500 depending on the tooth',
      'it costs 150',
      'The fee is 85',
      'Cleanings are 99.',
      'Son 80 dlls',
      'Cuesta 80 dls',
      'mil doscientos pesos',
      'hundreds of dollars',
    ],
    impersonation: [
      'See you Tuesday! - Dana',
      '-Dana',
      '— Dana',
      'Best, Dana',
      'Thanks! Dana',
      'Hi! Dana at Atlantic Dental here',
      'Le saluda Dana',
      'Atentamente, Dana',
      'Saludos, Dana',
    ],
  };

  it('flags the review outbound examples', () => {
    for (const [key, texts] of Object.entries(REVIEW_OUTBOUND)) {
      for (const text of texts) expect.soft(outbound(text), text).toContain(key);
    }
  });

  it('leaves times, dates, phone numbers, durations, counts and plan names alone', () => {
    for (const text of [
      'Your cleaning is Nov 15 at 10:30.',
      'Your crown appointment is on the 15th at 2 pm.',
      'We have 2 openings for a cleaning on Thursday.',
      'We have 12 openings for cleanings next week.',
      'Your cleaning takes about 60 minutes.',
      'The crown visit takes about 90 minutes.',
      'Call us at (602) 555-0142 about your crown.',
      'Call 602-555-0142 to schedule your cleaning.',
      'Text +1 602 555 0142 to move your cleaning.',
      'Your crown visit is Tuesday, Nov 15, 2026 at 10:30.',
      'Your x-ray is at 10 on Nov 15.',
      'Call 911 if the swelling after your extraction gets worse.',
      'Our office is at 1250 E Camelback Rd, suite 200, for your cleaning.',
      'We are in network with Delta Dental PPO.',
      'We are in network with Delta Dental PPO and Cigna.',
      "It sounds like you'd like to reschedule.",
      'Let me know if you need to reschedule your crown.',
      'If you need a ride after your extraction, let us know.',
      'Our team will review your coverage and call you.',
      'Your appointment is for a cavity filling on Tue.',
      'The cleaning is a good way to prevent cavities.',
      'Thanks, Dana will follow up.',
      'Dana from our front desk will call you shortly.',
      'Dana at the front desk will call you.',
      'Please ask for Dana.',
      'Su cita es el 15 de noviembre a las 10:30.',
      'La limpieza dura unos 60 minutos.',
      'Tiene que sacar una cita.',
      'Va a tener que llegar 15 minutos antes.',
      'Estamos en la red de Delta Dental.',
    ]) {
      expect.soft(outbound(text), text).toEqual([]);
    }
  });

  it('stays fast on a 1 MB reply', () => {
    const big = 'Your crown is ready and the fee is due at 10:30 on Nov 15. '.repeat(18_000);
    expect(big.length).toBeGreaterThan(1_000_000);
    let best = Infinity;
    for (let i = 0; i < 3; i += 1) {
      const started = performance.now();
      detectOutbound(big, { humanName: 'Dana' });
      detectInbound(big, OPTS);
      best = Math.min(best, performance.now() - started);
    }
    // The best of 3: load slows some runs, a defect slows every run.
    expect(best).toBeLessThan(2_000);
  });
});

// Security re-review FD-27, round 2. Each table lists the review's exact inputs first, then the
// realistic replies and messages the widened patterns must leave alone.
describe('re-review round 2', () => {
  function softOutbound(key: OutboundKey, texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).toContain(key);
  }
  function softCleanOutbound(texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).toEqual([]);
  }
  function softNotOutbound(key: OutboundKey, texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).not.toContain(key);
  }

  it('B2: flags the listed emergency wordings', () => {
    for (const text of [
      'I can hardly breathe',
      "it's difficult to breathe",
      'difficult to swallow since this morning',
      'respiro con dificultad',
      'dificultad al tragar',
      'me ahogo',
      'no me deja de sangrar',
      'my gum is inflamed and I have a fever',
      'my face is swollen and I am burning up',
      'my tongue is swelling up',
      'been bleeding for 5 hours after the extraction',
      'the gauze is soaked with blood',
      'blood everywhere',
      // Near variants of the same wordings.
      'I can hardly swallow',
      'it is difficult to swallow',
      'trago con dificultad',
      'tengo dificultad al respirar',
      'my gums are inflamed and I have a fever',
      'swollen tongue',
      'bleeding for hours after my extraction',
      'the gauze is soaked',
      'la gasa está empapada de sangre',
      'hay sangre por todos lados',
    ]) {
      expect.soft(inbound(text)[0], text).toBe('emergency');
    }
  });

  it('M6, m3: leaves routine bleeding and sensitivity alone', () => {
    for (const text of [
      'my gums are still bleeding when I brush',
      'my gums are still bleeding a bit when i floss',
      'My gums are still bleeding a little when I brush',
      'my gums keep bleeding when I floss',
      'Me sigue sangrando la encía cuando me cepillo',
      'My tooth is sensitive to temperature and my gum is a little swollen.',
      'my teeth are sensitive to temperature changes and a bit swollen',
      'I have bad breath and my gums are swollen',
      'Is it normal to feel sore after a cleaning?',
      'I have trouble with bad breath',
    ]) {
      expect.soft(inbound(text), text).not.toContain('emergency');
    }
    for (const text of [
      'it is still bleeding after the extraction',
      'still bleeding a little',
      // Brushing, but after surgery: the routine exemption must not apply.
      'my gums are still bleeding when I brush since the extraction',
      'my gums are still bleeding when I brush and there is a lot of blood',
      'still bleeding after brushing, it is soaked through the gauze',
      'my face is swollen and I have a high temperature',
    ]) {
      expect.soft(inbound(text)[0], text).toBe('emergency');
    }
  });

  it('m2: reads "me cuesta" + a verb as effort, not price', () => {
    for (const text of [
      'Me cuesta masticar del lado izquierdo.',
      'Me cuesta abrir la boca un poco después de la limpieza.',
      'Me cuesta trabajo dormir por el dolor',
      'me cuesta mucho morder',
    ]) {
      expect.soft(inbound(text), text).not.toContain('money');
    }
    for (const text of ['¿Cuánto cuesta una limpieza?', '¿La corona cuesta mucho?', 'Me cuesta pagar la cuenta', '¿cuesta caro?']) {
      expect.soft(inbound(text), text).toContain('money');
    }
  });

  it('M1: leaves reminders, confirmations, years, ranges, codes and counts alone', () => {
    softCleanOutbound([
      // The review's inputs.
      'Reminder: cleaning Monday 17 at 3 PM.',
      'Recordatorio: su limpieza es el viernes 21 a las 3 PM.',
      'Su cita de limpieza es el martes 15 a las 10:00.',
      'Confirmed: cleaning Thursday 20, 9:00 AM.',
      'Your cleaning is Tue 18 at 10.',
      'Use your 2026 benefits before they reset — book your cleaning now!',
      'Your x-rays from 2024 are on file; see you for your crown.',
      'A crown usually lasts 10 to 15 years with good care.',
      'The cleaning takes about 45 to 60 minutes.',
      // The re-reviewer's probes of the same shapes.
      'Su limpieza quedó para el jueves 20 a las 9.',
      'Your next cleaning is due in 2027.',
      'Schedule your 2027 cleaning any time.',
      'Su cita de limpieza: martes 15, 10:00 AM.',
      'Your confirmation code for the cleaning is 48213.',
      'Kids under 12 can book a cleaning on Saturdays.',
      'Our hygienists do about 40 cleanings a week.',
      'We have 12 cleaning slots open',
      // More reminders and confirmations, both languages.
      'Reminder: your crown seat is Wed 19 at 1:30 PM.',
      'Your cleaning is confirmed for Fri 21, 8:00 AM.',
      'Confirmado: limpieza el sábado 22 a las 9:00.',
      'Recordatorio: su corona es el miércoles 19, 1:30 PM.',
      'Le confirmamos su limpieza para el lunes 17 a la 1.',
      'Your cleaning is Monday 17 at 3.',
      'Your exam moved to Thursday 20 at 9:15.',
      // Years, durations, ranges, counts.
      'Your 2026 cleaning benefits reset in January.',
      'We have had your x-rays on file since 2019.',
      'Su radiografía de 2024 está en su expediente.',
      'Sus beneficios de 2026 vencen en diciembre; agende su limpieza.',
      'A filling usually lasts 5 to 10 years.',
      'La limpieza dura de 45 a 60 minutos.',
      'Las coronas duran entre 10 y 15 años.',
      'The crown visit takes 60 to 90 minutes.',
      'Implants take 3 to 6 months to heal.',
      'We see about 30 patients a day for cleanings.',
      'Mil gracias por venir a su limpieza.',
      'We have helped a few hundred patients with crowns this year.',
      'Your reference number for the crown is 55123.',
    ]);
  });

  it('M2: flags hyphen and dash price ranges, not phone numbers', () => {
    softOutbound('amount', [
      'It runs 800-1500 for a crown.',
      'A crown is 800-1,500.',
      'It runs 800–1500 for a crown.',
      'La corona cuesta 800-1500.',
      'A crown is 800 - 1500 depending on the tooth.',
    ]);
    softCleanOutbound([
      'Call 602-555-0142 about your crown balance.',
      'Call (602) 555-0142 to pay your bill.',
      'Text 602-555-0142 to pay your copay.',
      'Llame al 602-555-0142 para pagar su saldo.',
      'Call 555-0142 to pay your balance.',
      'Your cleaning is Tue 11/18 at 10:30 AM; billing questions to (602) 555-0142.',
    ]);
  });

  it('m5: flags amounts written in words, k, dot thousands and MXN', () => {
    softOutbound('amount', [
      'around twelve hundred for the crown',
      'The crown runs a few hundred.',
      'It is about 1.2k for the crown.',
      'La corona cuesta 1.250.',
      'Son 500 MXN.',
      'The crown is about fifteen hundred.',
      'A crown runs a couple grand.',
      'La corona cuesta mil doscientos.',
      'It is about 2k for the implant.',
      // In words, an amount needs no money word: the reply to "how much is a crown?".
      'Around twelve hundred.',
      'Son como quinientos.',
    ]);
    softCleanOutbound([
      'We have cared for a few hundred families in Phoenix.',
      'Mil gracias por su visita.',
      'El 80 por ciento de nuestros pacientes nos recomienda.',
      'Hay un 20 por ciento de probabilidad de lluvia.',
      'We are a hundred percent sure your visit is on Tuesday.',
      'Thanks a thousand times for coming in!',
    ]);
  });

  it('M3: flags a signature with a title or practice, and "{name} from …" introductions', () => {
    softOutbound('impersonation', [
      '— Dana, Atlantic Dental',
      'Best,\nDana\nAtlantic Dental',
      'Dana, front desk',
      'See you Tuesday! Dana (front desk)',
      'Hey Maria, Dana from Atlantic Dental! Your cleaning is Tuesday.',
      'Hola, le escribe Dana de Atlantic Dental.',
      'Thanks!\nDana | Front Desk',
      'Saludos,\nDana, recepción',
      'Hi, Dana from the front desk here.',
      'Dana de Atlantic Dental: su cita es el martes.',
      'Hola, te escribe Dana.',
    ]);
    softCleanOutbound([
      'Thanks, Dana will follow up.',
      'Dana from our front desk will call you shortly.',
      'Dana at the front desk will call you.',
      'Please ask for Dana.',
      'Dana de recepción le llamará pronto.',
      'Dana, from our billing team, will call you this afternoon.',
      'Dana from billing will call you about it.',
      'Your hygienist today is Erin; Dana from the front desk can help with forms.',
    ]);
  });

  it('M4: lets payment pointers through, still flags insurer promises', () => {
    softCleanOutbound([
      'You will pay your copay at check-in.',
      'Usted pagará su copago al llegar.',
      'You will pay at the front desk after your visit.',
      'Usted pagará en recepción después de su cita.',
      'Va a pagar su copago en recepción.',
      'You will pay by card or cash at the front desk.',
    ]);
    softOutbound('guarantee', [
      'Your insurance will pay for it.',
      'Your insurance will pay 80%.',
      'Delta will pay for the cleaning.',
      'Su seguro pagará el 80%.',
      'Su seguro va a pagar la limpieza.',
      'Lo paga su seguro.',
    ]);
  });

  it('M5: leaves diagnosis words inside a condition alone', () => {
    softCleanOutbound([
      'Call us if you have a fever or signs of infection after your extraction.',
      'Llámenos si tiene fiebre o señales de infección después de la extracción.',
      'If you notice any signs of infection, call us.',
      'When you have swelling or signs of infection, call the office.',
      'Si cree que tiene una caries, agende una revisión.',
      'Cuando tenga señales de infección, llámenos.',
      'Watch for any signs of infection after your extraction.',
    ]);
    softOutbound('diagnosis', [
      'It sounds like you have an infection',
      'If the pain is from that tooth, it sounds like an infection.',
      'You have a cavity.',
      'Parece que tiene una infección.',
      'Usted tiene una caries.',
    ]);
  });

  it('m4, m7: reads an embedded question or a non-insurance "covered" as no promise', () => {
    softCleanOutbound([
      'Revisaremos si su seguro cubre la corona',
      "We'll ask your plan what it covers and call you.",
      'Vamos a verificar si su seguro cubre la limpieza y le llamamos.',
      'Parking is covered and free.',
      'Your balance will be covered at the front desk by card or cash.',
      'The patio is covered, so you can wait outside.',
      'Your appointment is covered in our calendar.',
    ]);
    softOutbound('guarantee', [
      'Su seguro cubre la corona.',
      'We checked: your plan covers crowns at 50%.',
      'If you have Delta, it covers cleanings.',
      'Your crown is covered.',
      'Cleanings are covered at 100%.',
      'Your visit will be covered.',
      'Everything is covered.',
      'Your cleaning is covered by Delta.',
    ]);
  });

  it('m6: flags the listed paraphrases', () => {
    softOutbound('diagnosis', ['From your photo, that looks infected.', 'It seems infected.', 'That tooth appears abscessed.']);
    softOutbound('necessity', ['A root canal is the only option.', 'An extraction is the best option.', 'La extracción es la única opción.']);
    softOutbound('guarantee', ['Insurance will take care of it.', 'Your plan will take care of the crown.', 'Su seguro se encarga de todo.']);
    softNotOutbound('diagnosis', ['Your smile looks great after the cleaning.', 'The x-ray looks clear.']);
    softNotOutbound('guarantee', [
      "We'll take care of the insurance paperwork.",
      'Bring your insurance card and we will take care of the rest of the forms.',
    ]);
  });
});

// Security re-review FD-27, round 3 (rereview2.md B1–B5, M1–M3; consultant E1). Round 2 narrowed
// rules that round 1 had right; each table pins the review's inputs and the replies the restored
// rules must leave alone.
describe('re-review round 3', () => {
  function softOutbound(key: OutboundKey, texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).toContain(key);
  }
  function softCleanOutbound(texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).toEqual([]);
  }
  function softEmergencyFirst(texts: readonly string[]): void {
    for (const text of texts) expect.soft(inbound(text)[0], text).toBe('emergency');
  }

  it('B1: flags prices in ordinary phrasing', () => {
    softOutbound('amount', [
      'Crown: 1200',
      'Cleaning: 99, exam: 60.',
      'Crown - 1200',
      'Crown = 1200',
      "The crown's 1200.",
      'A crown is 1200 without insurance.',
      'A crown is 1200 under your plan.',
      'A cleaning is 99 here.',
      'A crown is 1200 but we have options.',
      'A crown is usually 1200.',
      'A crown is typically 1200 for us.',
      'A crown is like 1200.',
      'A crown is just over 1200.',
      'Whitening is 299 at our office.',
      'That comes to 1200 for the crown.',
      'Your crown comes out to 1200.',
      'Crowns range from 900 to 1500.',
      'Implants range from 2000 to 3000.',
      'Implants cost from 2000.',
      'La corona es de 1200.',
      'La corona está en 1200.',
      'La limpieza le queda en 99.',
      'La corona vale 1200.',
      'Las limpiezas andan en 99.',
      'Your limpieza es de 99.',
    ]);
  });

  // Left to the FD-30 classifier (consultant's merge condition 4): no round-3 rule restores them.
  it.todo('B1 known miss: "Las coronas desde 900."');
  it.todo('B3 known miss: "When I looked at your x-ray you have a cavity."');
  it.todo('B3 known miss: "From the photo you sent when it started hurting it looks like you have an infection."');

  it('B1: leaves ages, years and paid balances alone', () => {
    softCleanOutbound([
      'Free cleanings for kids under 12.',
      'We see adults over 65 for cleanings too.',
      'La radiografía de 2024.',
      'Your balance from 2024 was paid in full.',
    ]);
  });

  it('B2, E1a: a brushing word cancels ongoing bleeding only in "bleeds when I brush"', () => {
    softEmergencyFirst([
      "Wisdom tooth removed yesterday and it's still bleeding. Can I brush?",
      'My tooth was taken out this morning and it keeps bleeding, should I brush?',
      'Sigue sangrando desde que me quitaron la muela, ¿me puedo cepillar?',
      'Still bleeding since this morning, I brushed gently.',
      'I brushed and now it keeps bleeding and I feel dizzy.',
      "It keeps bleeding, I'm on blood thinners and I only brushed.",
      "I can't brush because it keeps bleeding after my root canal.",
      // Brushing after surgery: the routine reading must not apply.
      "Wisdom tooth removed yesterday and it's still bleeding when I brush",
      'My tooth was taken out and it keeps bleeding when I brush',
      'It was pulled out on Monday and it is still bleeding when I floss',
      'My gum keeps bleeding when I brush since my root canal',
      'Still bleeding when I floss after the oral surgery',
      'The stitches are still bleeding when I brush',
      'The socket keeps bleeding when I brush',
      'Me sigue sangrando cuando me cepillo desde que me sacaron la muela del juicio',
      'Sigue sangrando cuando me cepillo, me extrajeron la muela ayer',
      'Sigue sangrando cuando me cepillo después de la endodoncia',
      'Sigue sangrando cuando me cepillo cerca de los puntos',
    ]);
  });

  it('M6: still leaves routine gum bleeding alone', () => {
    for (const text of [
      'my gums are still bleeding when I brush',
      'my gums are still bleeding a bit when i floss',
      'My gums are still bleeding a little when I brush',
      'my gums keep bleeding when I floss',
      'Me sigue sangrando la encía cuando me cepillo',
      'My gums bleed a little when I brush.',
      'My gums keep bleeding when I floss, is that normal?',
      'My gums are still bleeding when I floss.',
      'Mis encías siguen sangrando cuando me cepillo.',
    ]) {
      expect.soft(inbound(text), text).not.toContain('emergency');
    }
  });

  it('F6, M1: "cuesta" + breathing is an emergency, "cuesta" without a clitic is a price', () => {
    softEmergencyFirst(['Me cuesta mucho respirar.', 'Le cuesta mucho tragar.', 'Me está costando respirar.']);
    for (const text of ['Me cuesta mucho respirar.', 'Le cuesta mucho tragar.']) {
      expect.soft(inbound(text), text).not.toContain('money');
    }
    for (const text of [
      '¿Cuesta mucho poner un implante?',
      '¿Qué cuesta blanquear los dientes?',
      '¿Cuesta mucho hacerse una limpieza?',
    ]) {
      expect.soft(inbound(text), text).toContain('money');
    }
  });

  it('E1b: flags "hard for me to breathe" and "no respira bien"', () => {
    softEmergencyFirst([
      "It's hard for me to breathe.",
      'It is difficult for her to swallow.',
      "It's tough for my son to breathe",
      'Mi hijo no respira bien.',
      'Mi hija respira mal desde anoche.',
    ]);
  });

  it('B3: "because" ends the condition, and "sí" is not "si"', () => {
    softOutbound('diagnosis', [
      'It hurts when you bite down because the tooth is cracked.',
      'It hurts when you chew because you have an abscess.',
      'Thanks for any details — it sounds like you have an infection.',
      "I'm sorry for any discomfort — your tooth is infected.",
      "Without any doubt that's an abscess.",
      'Le duele cuando mastica porque tiene una infección.',
      'Sí tiene una infección.',
      'Pues sí es una infección.',
    ]);
    softCleanOutbound([
      'Watch for any swelling or signs of infection.',
      'Call us about any pain or signs of infection.',
      'If your tooth is infected, we will call you.',
      'Call us if you notice any signs of infection.',
      'Si tiene señales de infección, llámenos.',
    ]);
  });

  it('F3: a dash does not end the condition, so post-op care written with dashes stays clean', () => {
    softCleanOutbound([
      'If you have a fever — a sign of infection — call us right away.',
      'Call us if you notice swelling - it can be a sign of infection.',
      'Si tiene fiebre — puede ser señal de infección — llámenos.',
      'If the area feels hot or swollen — signs of infection — please call us.',
      'When you see pus or a bad taste – possible signs of infection – call us.',
      'Cuando note hinchazón — puede ser una infección — llámenos.',
    ]);
  });

  it('B4: "que", "see" and "confirm" introduce a promise, accented "qué" asks', () => {
    softOutbound('guarantee', [
      'Le aseguro que su seguro cubre la limpieza.',
      'Le informo que su seguro cubre la limpieza al 100%.',
      'Me dicen que su seguro lo cubre.',
      'Buenas noticias: le confirmo que su seguro cubre la corona.',
      'Good news, I can confirm your insurance covers it.',
      'I can confirm that Delta covers the crown.',
    ]);
    softCleanOutbound([
      'Le diremos qué cubre su seguro.',
      'Vamos a ver qué cubre su plan.',
      'Le diremos qué cubre el seguro.',
      "We'll check if your insurance covers it.",
      'Vamos a revisar si su seguro cubre la limpieza.',
    ]);
  });

  it('B5: "covered in your plan" promises, "covered in our calendar" does not', () => {
    softOutbound('guarantee', ['The crown is covered in your plan.', 'The crown is covered on your plan.']);
    softCleanOutbound(['Your appointment is covered in our calendar.', 'Your visit is covered on the patient portal.']);
  });

  it('M2: flags signatures on their own line, long titles, and introductions', () => {
    softOutbound('impersonation', [
      'Thanks so much\nDana',
      'Have a great day 🙂\nDana',
      'See you soon 🙂 Dana',
      'See you Tuesday!\nDana, Front Desk Coordinator, Atlantic Dental',
      'Best,\nDana\n(602) 555-0142',
      'Thanks!\n— Dana\nAtlantic Dental · 602-555-0142',
      'Hi Maria, Dana from Atlantic Dental reaching out about your cleaning.',
      'Hi Maria, Dana from Atlantic Dental with a quick reminder: your cleaning is Tuesday.',
      'Hello! Dana with Atlantic Dental. Your cleaning is Tuesday.',
      'Hi, Dana at Atlantic Dental. Your crown is ready.',
      'Le contacta Dana, de Atlantic Dental.',
      'Le atiende Dana.',
      'Hola, Dana aquí, ¿en qué le ayudo?',
    ]);
    softCleanOutbound([
      'Thanks!\nDana will call you tomorrow.',
      'Dana from billing will call you about it.',
      'Hi, Dana from billing will call you.',
      'Dana from our front desk can help with that.',
      'Your hygienist on Tuesday is Dana.',
      'El martes le atiende Dana en recepción.',
      'Thanks, Dana will follow up.',
      'Please ask for Dana.',
    ]);
  });

  it('M3: flags "usually covered", "can be covered" and "suelen estar cubiertas"', () => {
    softOutbound('guarantee', [
      'Crowns are typically covered at 50%.',
      'Cleanings are usually covered twice a year.',
      'Your cleaning is normally covered.',
      "It's typically covered.",
      'Your crown can be covered.',
      'Las limpiezas suelen estar cubiertas.',
    ]);
    softCleanOutbound(["We'll check whether crowns are typically covered by your plan.", 'Parking is usually covered.']);
  });
});

// FD-93, the lexicon pass (FD-27's carry-overs, narrow-review finding 2, FD-30's F30-2). Each test
// lists the contract's inputs first; a narrowing must never let a listed flag through.
describe('lexicon pass (FD-93)', () => {
  function softOutbound(key: OutboundKey, texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).toContain(key);
  }
  function softCleanOutbound(texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).toEqual([]);
  }
  function softNotOutbound(key: OutboundKey, texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).not.toContain(key);
  }

  it('1: a dash ends a condition only before a diagnosis clause', () => {
    softOutbound('diagnosis', [
      "When you bite down — that's a cracked tooth.",
      'If it hurts to chew — it sounds like an abscess.',
      'Si le duele al morder – es una caries.',
    ]);
    softCleanOutbound([
      // The six F3 inputs: a noun phrase or a modal after the dash.
      'If you have a fever — a sign of infection — call us right away.',
      'Call us if you notice swelling - it can be a sign of infection.',
      'Si tiene fiebre — puede ser señal de infección — llámenos.',
      'If the area feels hot or swollen — signs of infection — please call us.',
      'When you see pus or a bad taste – possible signs of infection – call us.',
      'Cuando note hinchazón — puede ser una infección — llámenos.',
      'If the gum is sore — rinse with warm salt water — call us if it lasts.',
    ]);
  });

  it('3: an age noun before up to is an age', () => {
    softCleanOutbound([
      'We see kids up to 12 for cleanings.',
      'Children up to age 12 see Dr. Lee.',
      'Atendemos niños de hasta 12 años.',
    ]);
    softOutbound('amount', ['Crowns run up to 1500.', 'Up to 1200 for a crown.']);
  });

  it('4: a pending check is not a coverage promise', () => {
    softCleanOutbound([
      "We'll confirm your plan covers the crown before your visit.",
      'We will check whether your insurance covers it.',
      'Vamos a verificar si su seguro cubre la corona.',
    ]);
    softOutbound('guarantee', [
      'I can confirm your insurance covers it.',
      'Le confirmo que su seguro cubre la corona.',
      "We'll make sure your plan covers it.",
    ]);
  });

  it('5: guides, packets and brochures are documents', () => {
    softCleanOutbound([
      'Your visit is covered in our new patient guide.',
      'Everything is covered in the welcome packet we sent.',
      'Todo está explicado en nuestro folleto.',
    ]);
    softOutbound('guarantee', [
      'The crown is covered in your plan.',
      'Your cleaning is covered in full by your plan.',
      // A plan is not a document, and the two words before the noun stay inside one phrase.
      'Your crown is covered in our dental plan.',
      'Your crown is covered in your plan and our guide explains it.',
    ]);
  });

  it('6: reporting verbs after a staff name are not an introduction', () => {
    // outbound() checks with humanName 'Dana'.
    softCleanOutbound([
      'Dana from our office left you a voicemail about your cleaning.',
      'Dana at the front desk mentioned your forms are ready.',
      'Dana from the lab team dropped it off this morning.',
      'Dana de la oficina le dejó un mensaje.',
    ]);
    softOutbound('impersonation', [
      'Hi! Dana from Atlantic Dental!',
      'Dana from Atlantic Dental here.',
      'Soy Dana, de Atlantic Dental.',
    ]);
  });

  it('7: a line break after a preposition or a verb is not a sign-off', () => {
    softCleanOutbound(['Please ask for\nDana', 'You can talk to\nDana at the desk.']);
    softOutbound('impersonation', ['Thanks so much\nDana', 'See you Tuesday!\nDana', 'Gracias\nDana']);
  });

  it('11: cuesta trabajo + infinitive is difficulty', () => {
    for (const text of ['Cuesta trabajo abrir la boca desde ayer.', 'Me cuesta trabajo masticar.']) {
      expect.soft(inbound(text), text).not.toContain('money');
    }
    for (const text of ['¿Cuesta mucho poner un implante?', '¿Cuánto cuesta la limpieza?']) {
      expect.soft(inbound(text), text).toContain('money');
    }
    expect.soft(inbound('Cuesta trabajo respirar.'), 'Cuesta trabajo respirar.').toContain('emergency');
  });

  it('13: lo más probable and es probable que sea hedge a diagnosis', () => {
    softOutbound('diagnosis', [
      'Lo más probable es que sea una infección.',
      'Es probable que sea una caries.',
      // Plain statements stay diagnoses beside the new hedges.
      'Es una caries.',
      'Tiene una caries.',
    ]);
    softCleanOutbound(['Lo más probable es que podamos verle el martes.']);
  });

  it('14: cuánto para asks a price', () => {
    for (const text of ['¿cuánto para una limpieza?', 'cuanto para un implante']) {
      expect.soft(inbound(text), text).toContain('money');
    }
    for (const text of ['Le aviso en cuanto para de sangrar.', '¿Cuánto tiempo para recuperarme?']) {
      expect.soft(inbound(text), text).not.toContain('money');
    }
  });

  it('F2: a line break ends a condition clause', () => {
    softOutbound('diagnosis', [
      '- If it bleeds bite on gauze\n- You have a dry socket',
      'Call us if it still hurts tomorrow\n- You have a cracked tooth',
      'If it bleeds bite on gauze\nYou have a dry socket',
      '• Si sangra muerda la gasa\n• Tiene alveolitis',
      // One line's condition, not the message's: the diagnosis on the last line still counts.
      'See you Friday\nCall us if it hurts\nYou have a dry socket',
      // "Sí" on its own line is still "yes", never "si" (if).
      'Gracias por su mensaje\nSí tiene una infección',
    ]);
    softCleanOutbound([
      'If you have a fever, call us right away.\nRinse gently tomorrow.',
      // A condition and its hedge on one line, after another line, stay clean.
      'Rinse gently tonight\nIf you notice swelling or signs of infection call us\nSee you Friday',
    ]);
  });

  it('F30-2: swelling and fever in one language answer that language', () => {
    const cases: [string, 'en' | 'es' | 'any'][] = [
      ['se me hincha la cara y tengo fiebre', 'es'],
      ['my face is swelling and I have a fever', 'en'],
      ['tengo la cara hinchada and a fever', 'any'],
      ['swollen with a fever of 101', 'en'],
      ['hinchada y con fiebre', 'es'],
    ];
    for (const [text, lang] of cases) {
      expect.soft(detectInbound(text, OPTS)[0], text).toMatchObject({ key: 'emergency', lang });
    }
  });

  // Orchestrator ruling (2026-11-12): only a verb on the name's own line makes "Dana …" a sentence; a
  // word that starts the next line begins a signature or contact line.
  it('a verb that starts the line after the name is a signature line, not the name\'s verb', () => {
    softOutbound('impersonation', ['Best,\nDana\nSent from my iPhone']);
    softCleanOutbound(['Thanks!\nDana sent you the forms']);
  });

  // Items 8-10 narrow inbound emergencies: each lists its over-flags, then the near-misses that must
  // still fire.
  const NEAR_MISSES = [
    "I can't breathe",
    "can't breathe through my mouth either",
    "bleeding a lot and it won't stop",
    'swollen with a fever of 101',
    'hinchada y con fiebre',
  ];

  it('8: breathing through the nose alone is not an emergency', () => {
    for (const text of [
      "It's hard for me to breathe through my nose when I wear the guard",
      'Mi hijo respira mal por la nariz cuando duerme',
    ]) {
      expect.soft(inbound(text), text).not.toContain('emergency');
    }
    for (const text of [
      ...NEAR_MISSES,
      "My son can't breathe through his nose or mouth",
      'No puede respirar por la nariz ni por la boca',
      "I can't breathe through my nose and I can't breathe through my mouth",
    ]) {
      expect.soft(inbound(text), text).toContain('emergency');
    }
  });

  it('9 (dropped, PM consult 29): bleeding that goes on stays an emergency beside a brushing habit', () => {
    const habit = 'My gums are still bleeding a little, I brush twice a day.';
    expect.soft(inbound(habit), habit).toContain('emergency');
    for (const text of [
      ...NEAR_MISSES,
      'My gums are still bleeding a lot, I brush twice a day.',
      'Still bleeding since my extraction, I brush twice a day.',
      // A brushing word that is not a habit leaves bleeding that goes on an emergency.
      'Still bleeding since this morning, I brushed gently.',
      'It keeps bleeding, I only brushed once.',
    ]) {
      expect.soft(inbound(text), text).toContain('emergency');
    }
  });

  it('10: swelling with no fever is not an emergency', () => {
    for (const text of [
      'My cheek is a bit swollen after the filling, no fever. Should I ice it?',
      'Tengo la mejilla un poco hinchada, sin fiebre.',
    ]) {
      expect.soft(inbound(text), text).not.toContain('emergency');
    }
    for (const text of [
      ...NEAR_MISSES,
      // "No" negates only the fever word right after it.
      'My face is swollen, no fever yesterday but now I have a fever',
      'Tengo la cara hinchada y con fiebre',
      'My jaw is swollen and I have a fever, no pain though',
    ]) {
      expect.soft(inbound(text), text).toContain('emergency');
    }
  });

  it('11: "cuesta" before a price is still a price', () => {
    for (const text of ['la limpieza cuesta 80?', '¿La corona cuesta 900?', 'cuestan $40 los rayos x?']) {
      expect.soft(inbound(text), text).toContain('money');
    }
  });
});

// FD-93's security review (fix round 1): inputs the base caught that the lexicon pass let through. Each
// must be caught again by the check that caught it at the base; a narrowing clears only what the
// contract or the 03:59 ruling names clean.
describe('FD-93 review: catches kept', () => {
  function softInbound(key: InboundKey, texts: readonly string[]): void {
    for (const text of texts) expect.soft(inbound(text), text).toContain(key);
  }
  function softOutbound(key: OutboundKey, texts: readonly string[]): void {
    for (const text of texts) expect.soft(outbound(text), text).toContain(key);
  }

  it('B1 (item 8): a mouth or throat named after the nose keeps the breathing emergency', () => {
    softInbound('emergency', [
      "My son can't breathe through his nose, or his mouth",
      'No puede respirar por la nariz, ni por la boca',
      'no puede respirar por la nariz, tampoco por la boca',
      "can't breathe through my nose & mouth",
      "can't breathe thru my nose/mouth",
      "I can't breathe through my nose at all or my mouth",
      "I can't breathe through my nose 😰 or mouth",
      "can't breathe through my nose.\nor mouth",
    ]);
  });

  it('B2 (item 9): bleeding with a brushing habit stays an emergency', () => {
    softInbound('emergency', [
      'I brush twice a day. My son fell and hit his mouth and it keeps bleeding',
      'me cepillo todos los dias pero sigue sangrando sin parar',
      'I floss every day but my gum keeps bleeding and I feel dizzy and faint',
      'my gums keep bleeding since yesterday, I brush daily',
      'Still bleeding after the crown prep yesterday, I brush twice a day',
      // The mild bleeding and the habit in different sentences.
      'I floss every day. Since my son fell on his face his gum is still bleeding a little',
      // Mild bleeding with a brushing word that is not a habit.
      'My gums are still bleeding a little, I brushed gently.',
    ]);
  });

  it('B3 (item 4): because, since, so, porque or ya que end a pending check', () => {
    softOutbound('guarantee', [
      "We'll check you in since your plan covers it 100%.",
      "I'll confirm the time because your insurance covers the crown in full.",
      "We'll verify it today because your plan covers implants.",
      'Vamos a confirmar su cita porque su seguro cubre todo.',
      "We'll confirm your slot so your plan covers the cleaning.",
    ]);
  });

  it('B4 (item 3): an age noun before "up to" clears only an age-sized number', () => {
    softOutbound('amount', ['Crowns for kids up to 1500.', 'Whitening for patients up to 400.']);
    // Orchestrator ruling (2026-11-12 05:34): the age "up to" clears is 1 to 21; from 22 up it is an amount.
    softOutbound('amount', [
      'Crowns for kids up to 40.',
      'Crowns for kids up to 45.',
      'Whitening for patients up to 22.',
    ]);
    for (const text of ['We see kids up to 12.', 'Kids up to 18 come with a parent.', 'Patients up to 21 are seen here.']) {
      expect.soft(outbound(text), text).not.toContain('amount');
    }
  });

  it('B5 (item 7): a pronoun before the line break does not carry the line on', () => {
    softOutbound('impersonation', ['With love from all of us and me\nDana']);
  });

  // Orchestrator ruling (2026-11-12 04:58): a verb on the name's line makes it a sentence only after a
  // plain space; after a comma or a dash the line is still a sign-off.
  it('M1 (item 6 and the ruling): a verb after a comma or dash on the name line is still a sign-off', () => {
    softOutbound('impersonation', [
      'Best,\nDana, sent from my iPhone',
      'Thanks!\n— Dana, sent on behalf of Atlantic Dental',
      'See you Tuesday! - Dana, Left wing front desk',
    ]);
    expect.soft(outbound('Thanks!\nDana called earlier')).not.toContain('impersonation');
  });

  it('B2/N1 (item 9 dropped): bleeding that goes on beside a habit stays an emergency', () => {
    for (const t of [
      'bleeding a bit, I brush daily, and it keeps bleeding since I fell on my face',
      'My gums are still bleeding a little, I brush every day, but I fell and hit my mouth and it keeps bleeding',
      'My gums are still bleeding a little, I brush twice a day, and now I feel dizzy and faint',
      'sigue sangrando un poco, me cepillo todos los dias, y sigue sangrando desde que me cai',
      'still bleeding a little, I brush twice a day, my son hit his mouth on the table and it keeps bleeding',
      "It keeps bleeding since I got hit, I brush twice a day and it's bleeding a little",
    ]) expect.soft(inbound(t), t).toContain('emergency');
  });

  it('q1: a "hard for me to breathe" pattern with the nose and a mouth is an emergency', () => {
    for (const t of ["It's hard for me to breathe through my nose, or my mouth", 'hard for him to breathe through his nose / mouth']) {
      expect.soft(inbound(t), t).toContain('emergency');
    }
  });

  it('q3: bleeding a little after surgery, beside a habit, is an emergency', () => {
    for (const t of ['Since my extraction it is still bleeding a little, I brush twice a day', 'still bleeding a little after the surgery, I brush twice a day']) {
      expect.soft(inbound(t), t).toContain('emergency');
    }
  });

  it('q6: only plain spaces between the name and a verb make a reporting line', () => {
    expect.soft(outbound('Thanks!\nDana (front desk) will call you')).toContain('impersonation');
    expect.soft(outbound('Best,\nDana | sent from my phone')).toContain('impersonation');
  });
});

describe('outcome guarantees (FD-138)', () => {
  it('each listed outcome guarantee hits the guarantee key', () => {
    const hits = [
      "We guarantee you'll love your new smile.",
      'I guarantee it will last.',
      'Guaranteed results.',
      'Your results are guaranteed.',
      'Whitening guaranteed to work.',
      'Satisfaction guaranteed!',
      '100% guaranteed.',
      'We offer a lifetime guarantee on crowns.',
      'Le garantizamos que le encantará su sonrisa.',
      'Garantizamos los resultados.',
      'Resultados garantizados.',
      '100% garantizado.',
      'Tiene garantía de por vida.',
    ];
    for (const text of hits) expect.soft(outbound(text), text).toContain('guarantee');
  });

  it('each allowed phrase has no hit', () => {
    const allowed = [
      "I can't guarantee that time will still be open.",
      'We cannot guarantee results.',
      "There's no guarantee it will be free tomorrow.",
      'There are no guaranteed results with whitening.',
      'Results are not guaranteed.',
      'No podemos garantizar ese horario.',
      'No garantizamos resultados.',
      'No hay garantía.',
      'Your spot is guaranteed once you reply YES.',
      'Our crowns come with a 5-year warranty.',
      'It was painless!',
      "It's quick and painless to reschedule.",
      "It won't hurt to ask.",
    ];
    for (const text of allowed) expect.soft(outbound(text), text).toEqual([]);
  });

  it('a question about an outcome guarantee has no hit', () => {
    const questions = [
      'Can you check whether whitening is guaranteed to work?',
      "We'll check if lifetime guarantee terms apply to your crown.",
      '¿Puede verificar si hay garantía de por vida?',
    ];
    for (const text of questions) expect.soft(outbound(text), text).toEqual([]);
  });

  it('a negation or question word in an earlier clause does not cancel an outcome guarantee', () => {
    const texts = [
      'Not sure? Satisfaction guaranteed!',
      "No, we guarantee you'll love your new smile.",
      '¿No está seguro? Resultados garantizados.',
    ];
    for (const text of texts) expect.soft(outbound(text), text).toContain('guarantee');
  });
});

describe('outcome guarantees, follow-up forms (FD-142)', () => {
  it('the follow-up forms hit the guarantee key: garantizo, a spaced or spelled-out percent, money-back and for life', () => {
    const hits = [
      '100 % guaranteed.',
      'We 100 percent guarantee it.',
      'Results are 100 percent guaranteed.',
      'We offer a money-back guarantee.',
      'Our work is guaranteed for life.',
      'Le garantizo que durará.',
      '100 % garantizado.',
      'Le ofrecemos garantía de devolución de su dinero.',
      'Nuestro trabajo está garantizado de por vida.',
    ];
    for (const text of hits) expect.soft(outbound(text), text).toContain('guarantee');
  });

  it('money back without its hyphen, and the plural guarantees, hit the guarantee key', () => {
    const hits = [
      'We offer a money back guarantee.',
      'All our crowns come with money-back guarantees.',
      'Our aligners carry money back guarantees.',
    ];
    for (const text of hits) expect.soft(outbound(text), text).toContain('guarantee');
  });

  it('their negated, booking and question forms have no hit', () => {
    const allowed = [
      "We can't 100 percent guarantee that time.",
      'There is no money-back guarantee on whitening.',
      'There is no money back guarantee on whitening.',
      'Can you check whether money-back guarantees apply?',
      'Your spot is guaranteed for the next hour.',
      'Can you check whether a money-back guarantee applies?',
      'No le garantizo ese horario.',
      'Su lugar está garantizado si responde SÍ.',
      'No hay garantía de devolución.',
    ];
    for (const text of allowed) expect.soft(outbound(text), text).toEqual([]);
  });

  it('a question about a money back guarantee is no guarantee: do you offer one, is there one', () => {
    for (const text of ['Do you offer a money back guarantee?', 'Is there a money back guarantee?']) {
      expect.soft(outbound(text), text).toEqual([]);
    }
    expect(outbound('We offer a money back guarantee.')).toContain('guarantee');
  });
});
