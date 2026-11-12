// The Treatment follow-up cadence (spec §6.5 "Seeded workflows", FD-49): five steps from the day the plan was presented,
// each at 10:00 practice time, then a Front Office task when nobody answered. A reply starts the engine's quiet period
// instead of ending the run (`replied` is not an exit), so the assistant can take the conversation from there: the day 7
// and day 14 steps hand replies to the `treatment_followup` scenario. Every text has a Spanish twin that says the same and
// ends with the Spanish STOP line; a step type has no Spanish subject, so the one email subject stays English. No text
// names a treatment, a provider or an amount (the template checks refuse it at the seed).

import type { CadenceSettings } from '../../contracts.js';
import type { WorkflowSeed } from '../types.js';

const AT = '10:00';

const settings: CadenceSettings = {
  audience: { key: 'treatment_unscheduled', params: {} },
  steps: [
    {
      id: 's1',
      timing: { day: 2, at: AT },
      kind: 'message',
      channel: 'sms',
      template: "Hi {first_name}, it's {practice_name}, checking in after your visit. If you have questions about the treatment we talked about, just reply here. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, le escribe {practice_name} para saber cómo le fue después de su visita. Si tiene preguntas sobre el tratamiento que conversamos, solo responda a este mensaje. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's2',
      timing: { day: 7, at: AT },
      kind: 'assistant',
      channel: 'sms',
      scenario_key: 'treatment_followup',
      template: "Hi {first_name}, would you like us to find a time for your treatment? Reply with a day that suits you and we'll book it. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, ¿le gustaría que le busquemos un horario para su tratamiento? Responda con el día que le convenga y se lo reservamos. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's3',
      timing: { day: 14, at: AT },
      kind: 'assistant',
      channel: 'sms',
      scenario_key: 'treatment_followup',
      label: 'Objection question',
      template: "Hi {first_name}, is anything holding you back from scheduling: timing, cost, insurance, or questions for the doctor? Reply and we'll help. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, ¿hay algo que le impida programar su tratamiento: el momento, el costo, el seguro o preguntas para el doctor? Responda y le ayudamos. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's4',
      timing: { day: 30, at: AT },
      kind: 'message',
      channel: 'preferred',
      subject: 'Your treatment at {practice_name}',
      template: 'Hi {first_name}, a reminder from {practice_name}: your treatment is still waiting to be scheduled. Reply here or call {practice_phone}. Reply STOP to opt out.',
      template_es:
        'Hola {first_name}, un recordatorio de {practice_name}: su tratamiento todavía está pendiente de programar. Responda aquí o llame al {practice_phone}. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's5',
      timing: { day: 60, at: AT },
      kind: 'message',
      channel: 'preferred',
      label: 'Reactivation',
      template: "Hi {first_name}, we're here whenever you're ready to continue your treatment. Reply to book or ask anything. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, estamos aquí cuando esté listo para continuar su tratamiento. Responda para reservar o preguntarnos lo que necesite. Responda STOP para no recibir más mensajes.',
    },
  ],
  exit_on: ['treatment_scheduled'],
  on_exhausted: { team_key: 'front_office', title: 'Treatment follow-up: no reply after 60 days' },
  daily_cap: 50,
};

export const TREATMENT_SEED: WorkflowSeed = {
  key: 'treatment_followup',
  name: 'Treatment follow-up',
  description: 'Treatment presented but not scheduled, priority A first',
  pattern: 'cadence',
  kind: 'treatment',
  settings,
  on_in_atlantic: true,
  banner: null,
};
