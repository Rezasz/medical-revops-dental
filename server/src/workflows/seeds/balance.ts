// The Balance reminders cadence (spec §6.5 "Seeded workflows", FD-50): an email, a text, an email and a text on days 1, 7,
// 14 and 21 after a patient enters the audience, then a Billing task on day 30 and a high-priority escalation on day 45.
// Each reminder carries the patient's own pay link ({pay_link}, made per send) and never an amount: the amount is shown
// only on the pay page behind the link. Every text has a Spanish twin that says the same and ends with the Spanish STOP
// line; a step has no Spanish subject, so the two email subjects stay English. An email step with no email on file goes
// out as a text (FD-44), which is why every text carries STOP.

import type { CadenceSettings } from '../../contracts.js';
import type { WorkflowSeed } from '../types.js';

const AT = '10:00';

const settings: CadenceSettings = {
  audience: { key: 'balance_aging', params: {} },
  steps: [
    {
      id: 's1',
      timing: { day: 1, at: AT },
      kind: 'message',
      channel: 'email',
      subject: 'A message from {practice_name} billing',
      template:
        "Hi {first_name}, there's a balance on your account at {practice_name}. You can see it and pay securely here: {pay_link}. Questions? Reply to this email or call {practice_phone}. Reply STOP to unsubscribe.",
      template_es:
        'Hola {first_name}, hay un saldo pendiente en su cuenta de {practice_name}. Puede verlo y pagarlo de forma segura aquí: {pay_link}. ¿Tiene preguntas? Responda a este correo o llame al {practice_phone}. Responda STOP para cancelar la suscripción.',
    },
    {
      id: 's2',
      timing: { day: 7, at: AT },
      kind: 'message',
      channel: 'sms',
      template: "Hi {first_name}, a reminder from {practice_name}: there's a balance on your account. See it and pay securely: {pay_link}. Questions? Just reply. Reply STOP to opt out.",
      template_es:
        'Hola {first_name}, un recordatorio de {practice_name}: hay un saldo pendiente en su cuenta. Véalo y pague de forma segura: {pay_link}. ¿Tiene preguntas? Solo responda a este mensaje. Responda STOP para no recibir más mensajes.',
    },
    {
      id: 's3',
      timing: { day: 14, at: AT },
      kind: 'message',
      channel: 'email',
      subject: 'Your account at {practice_name}',
      template:
        'Hi {first_name}, your account at {practice_name} still shows a balance. You can pay securely here: {pay_link}, or reply and our billing team will help. Reply STOP to unsubscribe.',
      template_es:
        'Hola {first_name}, su cuenta en {practice_name} todavía tiene un saldo pendiente. Puede pagar de forma segura aquí: {pay_link}, o responda y nuestro equipo de facturación le ayudará. Responda STOP para cancelar la suscripción.',
    },
    {
      id: 's4',
      timing: { day: 21, at: AT },
      kind: 'message',
      channel: 'sms',
      template: 'Hi {first_name}, {practice_name} here. Your balance is still open. Pay securely at {pay_link} or call {practice_phone} to set up a plan. Reply STOP to opt out.',
      template_es:
        'Hola {first_name}, le escribe {practice_name}. Su saldo sigue pendiente. Pague de forma segura en {pay_link} o llame al {practice_phone} para acordar un plan de pagos. Responda STOP para no recibir más mensajes.',
    },
    { id: 's5', timing: { day: 30, at: AT }, kind: 'task', team_key: 'billing', title: 'Balance: no payment after 30 days', priority: 'normal' },
    { id: 's6', timing: { day: 45, at: AT }, kind: 'task', label: 'Escalation', team_key: 'billing', title: 'Balance: escalation after 45 days', priority: 'high' },
  ],
  // A reply goes to the balance_reply scenario (Billing) and the reminders stop while Billing talks. The escalation task
  // is the end of the cadence, so there is no exhausted task.
  exit_on: ['paid', 'replied'],
  on_exhausted: null,
  daily_cap: 50,
};

export const BALANCE_SEED: WorkflowSeed = {
  key: 'balance_reminders',
  name: 'Balance reminders',
  description: 'Patients with a balance older than 30 days. Never an amount',
  pattern: 'cadence',
  kind: 'balance',
  settings,
  on_in_atlantic: true,
  banner: null,
};
