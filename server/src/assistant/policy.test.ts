import { describe, expect, it } from 'vitest';
import { CATCH_ALL_SCENARIO, type Scenario } from '../contracts.js';
import { UNCLASSIFIED, type Classification } from './classify.js';
import { GUARDRAIL_CARDS } from './guardrails/cards.js';
import { flagSignals, greetingFor, hitSignals, messageLang, NO_SCENARIO_VIA, place, planFor, withGreeting } from './policy.js';
import { DEFAULT_ASSISTANT_SETTINGS } from './settings.js';

const scenario = (key: string): Scenario => ({
  key,
  title: key,
  when_applies: key,
  steps: '1. Help.',
  policy: 'auto',
  team_key: null,
  priority: 'normal',
  holding: null,
  completes_with: null,
  channels: [],
  openers: [],
  enabled: true,
});
const classified = (o: Partial<Classification>): Classification => ({ ...structuredClone(UNCLASSIFIED), ...o });

describe('policy', () => {
  it('an emergency acts first, then the opt-out; an opt-out alone silences every other card', () => {
    const code = hitSignals(
      [
        { key: 'emergency', lang: 'any', match: 'swelling + fever' },
        { key: 'money', lang: 'en', match: 'how much' },
      ],
      GUARDRAIL_CARDS,
    );
    expect(planFor(code, true)).toEqual({ kind: 'card', signal: { card: 'emergency', lang: 'any', source: 'code', match: 'swelling + fever' }, thenOptOut: true });
    const money = code.slice(1);
    expect(planFor(money, false)).toEqual({ kind: 'card', signal: money[0], thenOptOut: false });
    expect(planFor(money, true)).toEqual({ kind: 'opt_out', silent: money[0] });
    expect(planFor([], true)).toEqual({ kind: 'opt_out', silent: null });
    expect(planFor([], false)).toEqual({ kind: 'none' });

    const flags = flagSignals(classified({ language: 'es', flags: { ...UNCLASSIFIED.flags, money: true, clinical: true, emergency: true, opt_out: true } }), GUARDRAIL_CARDS);
    expect(flags.map((s) => [s.card, s.lang, s.source])).toEqual([
      ['emergency', 'es', 'flag'],
      ['clinical', 'es', 'flag'],
      ['money', 'es', 'flag'],
    ]);
    // A switched-off card is no signal.
    expect(flagSignals(classified({ flags: { ...UNCLASSIFIED.flags, money: true } }), GUARDRAIL_CARDS.filter((c) => c.id !== 'money'))).toEqual([]);
    expect(messageLang('any', 'es')).toBe('es');
    expect(messageLang('any', 'fa')).toBe('en');
    expect(messageLang('es', 'en')).toBe('es');
  });

  it('places the confident scenario, else the first hint naming an enabled one, else the front office draft', () => {
    const late = scenario('running_late');
    const recall = scenario('recall_reply');
    const off = { ...scenario('old'), enabled: false };
    const enabled = [late, recall];
    const hints = [
      { key: 'gone', scenario_key: 'old', via: 'wf:gone' },
      { key: 'recall', scenario_key: 'recall_reply', via: 'wf:recall' },
    ];
    expect(place(classified({ scenario_key: 'running_late', confidence: 'high' }), enabled, hints)).toEqual({ scenario: late, hint: null, via: 'running_late' });
    // A hint never overrides the classifier's choice, but its via names a scenario it also names.
    expect(place(classified({ scenario_key: 'recall_reply', confidence: 'high' }), enabled, hints)).toEqual({ scenario: recall, hint: null, via: 'wf:recall' });
    expect(place(classified({ scenario_key: 'running_late', confidence: 'low' }), enabled, hints)).toEqual({ scenario: recall, hint: 'recall', via: 'wf:recall' });
    expect(place(classified({ scenario_key: 'old', confidence: 'high' }), enabled, hints.slice(0, 1))).toEqual({ scenario: null, hint: null, via: NO_SCENARIO_VIA });
    expect(off.enabled).toBe(false);
  });

  it('the catch-all places the turn only when nothing else does: never a pick of it, never a hint naming it (FD-170)', () => {
    const late = scenario('running_late');
    const rest = scenario(CATCH_ALL_SCENARIO);
    const careful = { ...scenario('post_op_checkin'), policy: 'draft' as const };
    const enabled = [late, rest, careful];
    const fallback = { scenario: rest, hint: null, via: CATCH_ALL_SCENARIO };
    expect(place(classified({ scenario_key: 'running_late', confidence: 'high' }), enabled, [])).toEqual({ scenario: late, hint: null, via: 'running_late' });
    expect(place(classified({ scenario_key: null, confidence: 'high' }), enabled, [])).toEqual(fallback);
    expect(place(classified({ scenario_key: 'running_late', confidence: 'low' }), enabled, [])).toEqual(fallback);
    // The thread's active scenario as a hint naming the catch-all never shadows a workflow's hint after it.
    const hints = [
      { key: 'scenario', scenario_key: CATCH_ALL_SCENARIO, via: CATCH_ALL_SCENARIO },
      { key: 'late', scenario_key: 'running_late', via: 'wf:late' },
    ];
    expect(place(classified({ scenario_key: CATCH_ALL_SCENARIO, confidence: 'high' }), enabled, hints)).toEqual({ scenario: late, hint: 'late', via: 'wf:late' });
    expect(place(classified({ scenario_key: null, confidence: 'high' }), enabled, hints.slice(0, 1))).toEqual(fallback);
    // Review F1: an unsure lean towards a scenario a person checks, or a classifier that failed (UNCLASSIFIED: unsure,
    // nothing picked, no flags), is the front office draft as before, never an auto reply.
    const draft = { scenario: null, hint: null, via: NO_SCENARIO_VIA };
    expect(place(classified({ scenario_key: 'post_op_checkin', confidence: 'low' }), enabled, [])).toEqual(draft);
    expect(place(structuredClone(UNCLASSIFIED), enabled, [])).toEqual(draft);
    expect(place(classified({ scenario_key: null, confidence: 'low' }), enabled, [])).toEqual(draft);
    // Switched off, it is not among the enabled: the front office draft is back.
    expect(place(classified({ scenario_key: null, confidence: 'high' }), [late], [])).toEqual({ scenario: null, hint: null, via: NO_SCENARIO_VIA });
  });

  it('greets by channel, with the after-hours line when closed', () => {
    const g = DEFAULT_ASSISTANT_SETTINGS.greetings;
    expect(greetingFor('sms', DEFAULT_ASSISTANT_SETTINGS, false)).toBe(g.text);
    expect(greetingFor('whatsapp', DEFAULT_ASSISTANT_SETTINGS, true)).toBe(`${g.text}\n${g.after_hours}`);
    // FD-67 (F1): the website's chat panel shows the chat greeting and the after-hours line as page copy; no reply repeats them.
    expect(greetingFor('webchat', DEFAULT_ASSISTANT_SETTINGS, false)).toBeNull();
    expect(greetingFor('webchat', DEFAULT_ASSISTANT_SETTINGS, true)).toBeNull();
    expect(greetingFor('email', DEFAULT_ASSISTANT_SETTINGS, true)).toBeNull();
    expect(withGreeting('Hi', 'Sure.')).toBe('Hi\n\nSure.');
    expect(withGreeting(null, 'Sure.')).toBe('Sure.');
  });

  describe('a Spanish first message (FD-164)', () => {
    const both = { ...DEFAULT_ASSISTANT_SETTINGS, languages: ['en', 'es'] as ('en' | 'es')[] };
    const configured = { ...both, greetings_es: { text: 'Hola, soy el asistente virtual de la clínica.', after_hours: 'Cerramos por hoy.' } };
    const g = DEFAULT_ASSISTANT_SETTINGS.greetings;

    it('uses the practice\'s Spanish greetings when it wrote them', () => {
      expect(greetingFor('sms', configured, false, 'es', 'Quill Dental')).toBe('Hola, soy el asistente virtual de la clínica.');
      expect(greetingFor('whatsapp', configured, true, 'es', 'Quill Dental')).toBe('Hola, soy el asistente virtual de la clínica.\nCerramos por hoy.');
    });

    it("falls back to the code's Spanish default, with the practice and the human contact filled in", () => {
      const open = greetingFor('sms', both, false, 'es', 'Quill Dental');
      expect(open).toBe(
        'Hola, soy el asistente virtual de Quill Dental. Puedo reservar o mover una cita y responder preguntas. Responda DANA en cualquier momento para hablar con Dana.',
      );
      expect(greetingFor('sms', both, true, 'es', 'Quill Dental')).toBe(
        `${open}\nEstamos cerrados en este momento, pero aún puedo reservar o mover su cita. Dana le dará seguimiento a cualquier otra cosa cuando abramos.`,
      );
      // No human contact on file: no sentence that names one.
      const none = greetingFor('sms', { ...both, human_name: '' }, true, 'es', 'Quill Dental');
      expect(none).toBe(
        'Hola, soy el asistente virtual de Quill Dental. Puedo reservar o mover una cita y responder preguntas.\nEstamos cerrados en este momento, pero aún puedo reservar o mover su cita. El equipo le dará seguimiento a cualquier otra cosa cuando abramos.',
      );
    });

    it('keeps the practice\'s default language when English, other, unsure, or Spanish is not switched on', () => {
      expect(greetingFor('sms', configured, true, 'en', 'Quill Dental')).toBe(`${g.text}\n${g.after_hours}`);
      expect(greetingFor('sms', configured, true, null, 'Quill Dental')).toBe(`${g.text}\n${g.after_hours}`);
      expect(greetingFor('sms', { ...configured, languages: ['en'] }, true, 'es', 'Quill Dental')).toBe(`${g.text}\n${g.after_hours}`);
      expect(greetingFor('webchat', configured, true, 'es', 'Quill Dental')).toBeNull();
    });
  });
});
