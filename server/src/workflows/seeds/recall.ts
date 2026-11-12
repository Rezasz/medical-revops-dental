// The Recall cadence (spec §6.5 "Seeded workflows", FD-47): seven steps around the recall due date, each at 10:00 practice
// time, then a Front Office task when nobody answered. The call steps send their SMS fallback until FD-66 gives them a
// voice provider. Every text has a Spanish twin that says the same and ends with the Spanish STOP line; a step type has
// no Spanish subject, so the two email subjects stay English. No text names a treatment, a provider, an amount or a
// diagnosis (the template checks refuse it at the seed).

import type { CadenceSettings } from '../../contracts.js';
import type { WorkflowSeed } from '../types.js';

const AT = '10:00';

const settings: CadenceSettings = {
  audience: { key: 'recall_due', params: {} },
  steps: [
    {
      id: 's1',
      timing: { day: -30, at: AT },
      kind: 'message',
      channel: 'preferred',
      subject: 'Time to book your cleaning',
      template: "Hi {first_name}, it's {practice_name}. Your next cleaning is due next month. Reply here and we'll find a time that works for you. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, le escribe {practice_name}. Su próxima limpieza le corresponde el mes que viene. Responda aquí y buscaremos un horario que le convenga. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's2',
      timing: { day: 0, at: AT },
      kind: 'message',
      channel: 'sms',
      template: 'Hi {first_name}, your cleaning at {practice_name} is due now. Want us to find you a time this week or next? Just reply. Reply STOP to opt out.',
      template_es:
        'Hola {first_name}, su limpieza en {practice_name} ya le corresponde. ¿Quiere que le busquemos un horario esta semana o la próxima? Solo responda a este mensaje. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's3',
      timing: { day: 14, at: AT },
      kind: 'message',
      channel: 'sms',
      template: "Hi {first_name}, a reminder from {practice_name}: you're due for your cleaning. Reply with a day that suits you and we'll take care of the rest. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, un recordatorio de {practice_name}: ya le corresponde su limpieza. Responda con el día que le convenga y nos encargamos del resto. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's4',
      timing: { day: 30, at: AT },
      kind: 'assistant',
      channel: 'sms',
      scenario_key: 'recall_reply',
      template: 'Hi {first_name}, this is the {practice_name} virtual assistant. I can book your cleaning right here by text. Would mornings or afternoons be better? Reply STOP to opt out.',
      template_es:
        'Hola {first_name}, soy el asistente virtual de {practice_name}. Puedo reservar su limpieza aquí mismo por mensaje de texto. ¿Le vendría mejor por la mañana o por la tarde? Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's5',
      timing: { day: 45, at: AT },
      kind: 'call',
      label: 'Assistant call',
      fallback: {
        template: "Hi {first_name}, {practice_name} here. We'd love to see you for your cleaning. Reply here or call us at {practice_phone}. Reply STOP to opt out.",
        template_es:
          'Hola {first_name}, le escribimos de {practice_name}. Nos encantaría verle para su limpieza. Responda aquí o llámenos al {practice_phone}. Responda STOP para no recibir más mensajes.',
      },
    },
    {
      id: 's6',
      timing: { day: 60, at: AT },
      kind: 'call',
      label: 'Second call or text',
      fallback: {
        template: "Hi {first_name}, it's {practice_name}. Your cleaning is overdue. Reply with a good day and we'll book it for you. Reply STOP to opt out.",
        template_es:
          'Hola {first_name}, le escribe {practice_name}. Su limpieza está atrasada. Responda con un día que le venga bien y se la reservamos. Responda STOP para no recibir más mensajes.',
      },
    },
    {
      id: 's7',
      timing: { day: 90, at: AT },
      kind: 'message',
      label: 'Reactivation',
      channel: 'preferred',
      subject: 'We miss you at {practice_name}',
      template: "Hi {first_name}, it's been a while since your last cleaning at {practice_name}. Reply to book, or call {practice_phone}. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, ha pasado un tiempo desde su última limpieza en {practice_name}. Responda para reservar, o llame al {practice_phone}. Responda STOP para no recibir más mensajes.',
    },
  ],
  exit_on: ['booked', 'replied'],
  on_exhausted: { team_key: 'front_office', title: 'Recall: no reply after 90 days' },
  daily_cap: 50,
};

export const RECALL_SEED: WorkflowSeed = {
  key: 'recall',
  name: 'Recall',
  description: 'Patients due or overdue for a cleaning, from a month before the due date',
  pattern: 'cadence',
  kind: 'recall',
  settings,
  on_in_atlantic: true,
  banner: null,
};
