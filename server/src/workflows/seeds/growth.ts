// The three growth cadences (spec §6.5 "Seeded workflows", FD-61): Reactivation, No-show follow-up and Speed-to-lead
// follow-up. A date anchor's steps are at 10:00 practice time; a lead's (anchored on its first message) are hours after
// it. Every text has a Spanish twin that says the same and ends with the Spanish STOP line; a step type has no Spanish
// subject, so the email subjects stay English. No text names a treatment, a provider, an amount or a diagnosis (the
// template checks refuse it at the seed). Speed-to-lead sends on the lead's own conversation, whatever the step's channel
// says, so its steps say `preferred`.

import type { CadenceSettings } from '../../contracts.js';
import type { WorkflowSeed } from '../types.js';

const AT = '10:00';

const reactivation: CadenceSettings = {
  audience: { key: 'dormant', params: {} },
  steps: [
    {
      id: 's1',
      timing: { day: 0, at: AT },
      kind: 'message',
      channel: 'preferred',
      subject: 'We miss you at {practice_name}',
      template:
        "Hi {first_name}, it's been a while since we've seen you at {practice_name}, and we'd love to welcome you back. Reply here to book a visit, or call {practice_phone}. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, ha pasado un tiempo desde la última vez que le vimos en {practice_name} y nos encantaría darle la bienvenida de nuevo. Responda aquí para reservar una cita, o llame al {practice_phone}. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's2',
      timing: { day: 14, at: AT },
      kind: 'message',
      channel: 'preferred',
      subject: 'Time for a checkup?',
      template: "Hi {first_name}, it's {practice_name}. A checkup and cleaning is a good way to start again. Reply with a day that suits you and we'll find a time. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, le escribe {practice_name}. Una revisión y limpieza es una buena forma de empezar de nuevo. Responda con un día que le convenga y buscaremos un horario. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's3',
      timing: { day: 30, at: AT },
      kind: 'assistant',
      channel: 'sms',
      scenario_key: 'recall_reply',
      template: 'Hi {first_name}, this is the {practice_name} virtual assistant. Can I find you a time for a checkup and cleaning? Reply STOP to opt out.',
      template_es:
        'Hola {first_name}, soy el asistente virtual de {practice_name}. ¿Puedo buscarle un horario para una revisión y limpieza? Responda STOP para no recibir más mensajes.',
    },
  ],
  exit_on: ['booked', 'replied'],
  on_exhausted: null,
  daily_cap: 25,
};

const noShow: CadenceSettings = {
  audience: { key: 'no_show', params: {} },
  steps: [
    {
      id: 's1',
      timing: { day: 1, at: AT },
      kind: 'message',
      channel: 'sms',
      template: "Hi {first_name}, we missed you at {practice_name}. No problem, things come up. Reply here and we'll find a new time. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, no pudimos verle en {practice_name}. No se preocupe, a veces surgen imprevistos. Responda aquí y buscaremos un nuevo horario. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's2',
      timing: { day: 3, at: AT },
      kind: 'assistant',
      channel: 'sms',
      scenario_key: 'missed_visit',
      template: 'Hi {first_name}, would you like to rebook your visit? I can find you a time right here. Reply STOP to opt out.',
      template_es: 'Hola {first_name}, ¿le gustaría reprogramar su cita? Puedo buscarle un horario aquí mismo. Responda STOP para no recibir más mensajes.',
    },
    { id: 's3', timing: { day: 7, at: AT }, kind: 'task', team_key: 'front_office', title: 'No-show: not rebooked after a week' },
  ],
  exit_on: ['booked', 'replied'],
  // The day-7 task is the end.
  on_exhausted: null,
  daily_cap: 50,
};

const leadFollowup: CadenceSettings = {
  audience: { key: 'lead_not_booked', params: {} },
  steps: [
    {
      id: 's1',
      timing: { hours: 24 },
      kind: 'message',
      channel: 'preferred',
      subject: 'Your first visit at {practice_name}',
      template: 'Hi {first_name}, thanks for reaching out to {practice_name}! Would you like us to find a time for your first visit? Just reply. Reply STOP to opt out.',
      template_es:
        'Hola {first_name}, ¡gracias por escribir a {practice_name}! ¿Le gustaría que busquemos un horario para su primera visita? Solo responda. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's2',
      timing: { hours: 72 },
      kind: 'assistant',
      channel: 'preferred',
      scenario_key: 'new_patient_intake',
      subject: 'Your first visit at {practice_name}',
      template: "Hi, it's the {practice_name} virtual assistant. I can book your first visit by text in a minute. Want me to find a time? Reply STOP to opt out.",
      template_es:
        'Hola, soy el asistente virtual de {practice_name}. Puedo reservar su primera visita por mensaje de texto en un minuto. ¿Quiere que busque un horario? Responda STOP para no recibir más mensajes.',
    },
    { id: 's3', timing: { hours: 168 }, kind: 'task', team_key: 'front_office', title: 'New lead: not booked after a week' },
  ],
  exit_on: ['booked', 'replied'],
  on_exhausted: null,
  daily_cap: 50,
};

export const REACTIVATION_SEED: WorkflowSeed = {
  key: 'reactivation',
  name: 'Reactivation',
  description: 'Patients not seen for a year and a half or more, with nothing booked',
  pattern: 'cadence',
  kind: 'reactivation',
  settings: reactivation,
  on_in_atlantic: true,
  banner: null,
};

export const NO_SHOW_SEED: WorkflowSeed = {
  key: 'no_show_followup',
  name: 'No-show follow-up',
  description: 'Patients who missed a visit and have not rebooked',
  pattern: 'cadence',
  kind: 'no_show',
  settings: noShow,
  on_in_atlantic: false,
  banner: 'Doctible already sends no-show follow-ups for Atlantic. Switch this on only if you stop using Doctible for them.',
};

export const LEAD_FOLLOWUP_SEED: WorkflowSeed = {
  key: 'speed_to_lead_followup',
  name: 'Speed-to-lead follow-up',
  description: 'New people who wrote in and have not booked, followed up on the same conversation',
  pattern: 'cadence',
  kind: 'speed_to_lead',
  settings: leadFollowup,
  on_in_atlantic: true,
  banner: null,
};
