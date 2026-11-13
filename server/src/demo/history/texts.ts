import type { CadenceKind } from '../../contracts.js';
import type { Random } from '../../lib/random.js';

// The words demo history puts in conversations (FD-78): short, generic and invented, in the patient's language. No
// price, no diagnosis, no coverage promise, and never a staff member's name. A patient's first name appears only in a
// workflow's greeting, as the real cadences write it.

export type Lang = 'en' | 'es';

type Pair = { en: readonly string[]; es: readonly string[] };

const pickText = (rng: Random, p: Pair, lang: Lang): string => rng.pick(p[lang]);

/** What a patient writes, by the kind of question the scenario answers. */
const ASKS: Record<string, Pair> = {
  hours: {
    en: ['What time do you open on Saturdays?', 'Are you open on Monday morning?', 'What are your hours this week?'],
    es: ['¿A qué hora abren los sábados?', '¿Abren el lunes por la mañana?', '¿Cuál es su horario esta semana?'],
  },
  insurance: {
    en: ['Do you take my insurance plan?', 'Is my plan one that you work with?', 'Can you check if you are in network for me?'],
    es: ['¿Aceptan mi seguro dental?', '¿Trabajan con mi plan de seguro?', '¿Pueden revisar si están en mi red?'],
  },
  money: {
    en: ['I have a question about my bill.', 'Can someone explain the balance on my account?', 'I would like to set up a payment plan.'],
    es: ['Tengo una pregunta sobre mi factura.', '¿Alguien me puede explicar el saldo de mi cuenta?', 'Quisiera hacer un plan de pagos.'],
  },
  emergency: {
    en: ['I broke a tooth and it hurts.', 'My tooth is swollen and I need help today.', 'A piece of my tooth came off and I am in pain.'],
    es: ['Se me rompió un diente y me duele.', 'Tengo el diente hinchado y necesito ayuda hoy.', 'Se me cayó un pedazo de diente y tengo dolor.'],
  },
  clinical: {
    en: ['Is it normal for my gum to feel sore after the visit?', 'I have a question about my medication.', 'Can the doctor call me about my treatment?'],
    es: ['¿Es normal que me duela la encía después de la visita?', 'Tengo una pregunta sobre mi medicina.', '¿Puede llamarme el doctor sobre mi tratamiento?'],
  },
  cancel: {
    en: ['I need to cancel my appointment.', 'Something came up, can I move my visit?', 'I cannot make it on Thursday.'],
    es: ['Necesito cancelar mi cita.', 'Surgió algo, ¿puedo cambiar mi visita?', 'No puedo asistir el jueves.'],
  },
  late: {
    en: ['I am running about 15 minutes late.', 'Stuck in traffic, I will be a bit behind.'],
    es: ['Voy a llegar unos 15 minutos tarde.', 'Estoy atorado en el tráfico, llegaré un poco tarde.'],
  },
  new: {
    en: ['I am new in town and looking for a dentist.', 'Are you accepting new patients?', 'I would like to book a first visit.'],
    es: ['Soy nuevo en la ciudad y busco dentista.', '¿Están aceptando pacientes nuevos?', 'Quisiera agendar una primera visita.'],
  },
  recall: {
    en: ['I am due for a cleaning, can I book one?', 'Can I get a checkup and cleaning next week?', 'I got your reminder. What times do you have?'],
    es: ['Me toca una limpieza, ¿puedo agendar?', '¿Puedo tener una revisión y limpieza la semana que viene?', 'Recibí su recordatorio. ¿Qué horarios tienen?'],
  },
  records: {
    en: ['Can you send my records to another office?', 'I need a copy of my x-rays.'],
    es: ['¿Pueden enviar mis expedientes a otro consultorio?', 'Necesito una copia de mis radiografías.'],
  },
  general: {
    en: ['Hello, I have a quick question.', 'Hi, can you help me with something?', 'Good morning, could someone help me?'],
    es: ['Hola, tengo una pregunta rápida.', 'Hola, ¿me pueden ayudar con algo?', 'Buenos días, ¿alguien me puede ayudar?'],
  },
};

/** The ask a scenario key answers; an unknown key asks something general. */
function askKind(key: string | null): string {
  if (key === null) return 'general';
  if (/emergency/.test(key)) return 'emergency';
  if (/late/.test(key)) return 'late';
  if (/cancel|reschedule|missed|call_if/.test(key)) return 'cancel';
  if (/new_patient/.test(key)) return 'new';
  if (/recall|treatment|review/.test(key)) return 'recall';
  if (/insurance/.test(key)) return 'insurance';
  if (/balance|cost|financ|billing/.test(key)) return 'money';
  if (/clinical|prescription|post_op|complaint/.test(key)) return 'clinical';
  if (/records/.test(key)) return 'records';
  if (/hours|faq|referral/.test(key)) return 'hours';
  return 'general';
}

export const inboundText = (rng: Random, scenarioKey: string | null, lang: Lang): string => pickText(rng, ASKS[askKind(scenarioKey)] as Pair, lang);

export type ReplyKind = 'answer' | 'slots' | 'booked' | 'holding' | 'draft' | 'question' | 'thanks' | 'staff' | 'followup';

const REPLIES: Record<ReplyKind, Pair> = {
  answer: {
    en: ['Happy to help. Our hours are on our website, and a person can add more if you need it.', 'Thanks for asking. I have noted that for you.'],
    es: ['Con gusto. Nuestro horario está en nuestro sitio web, y una persona puede ayudarle más si lo necesita.', 'Gracias por preguntar. Lo anoté para usted.'],
  },
  slots: {
    en: ['I found a few times that could work. Which one do you prefer?', 'Here are some openings. Tell me which suits you.'],
    es: ['Encontré algunos horarios posibles. ¿Cuál prefiere?', 'Estos son algunos horarios disponibles. Dígame cuál le conviene.'],
  },
  booked: {
    en: ['You are all set. Your visit is booked.', 'Done. Your appointment is confirmed.'],
    es: ['Listo. Su visita quedó agendada.', 'Hecho. Su cita está confirmada.'],
  },
  holding: {
    en: ['Thanks. A member of our team will reply as soon as they can.', 'I have passed this to our team. They will get back to you.'],
    es: ['Gracias. Alguien de nuestro equipo le responderá lo antes posible.', 'Pasé su mensaje a nuestro equipo. Le responderán pronto.'],
  },
  draft: {
    en: ['Thanks for your message. We can help with that, and our team will confirm the details with you.', 'We have what we need. Here is what happens next.'],
    es: ['Gracias por su mensaje. Podemos ayudarle, y nuestro equipo confirmará los detalles con usted.', 'Tenemos lo que necesitamos. Esto es lo que sigue.'],
  },
  question: {
    en: ['Could you tell me which day works best for you?', 'Which time of day is easier for you, morning or afternoon?'],
    es: ['¿Me dice qué día le conviene más?', '¿Qué hora del día le queda mejor, mañana o tarde?'],
  },
  thanks: {
    en: ['Thank you, that works for me.', 'Great, thanks.', 'Perfect, thank you.'],
    es: ['Gracias, me parece bien.', 'Perfecto, gracias.', 'Muy bien, gracias.'],
  },
  staff: {
    en: ['Hello, this is the front desk team. I have looked into this and it is taken care of.', 'Thanks for waiting. We have updated your account and everything is in order.'],
    es: ['Hola, le escribe el equipo de recepción. Revisé su caso y ya está resuelto.', 'Gracias por esperar. Actualizamos su cuenta y todo está en orden.'],
  },
  followup: {
    en: ['Please let us know if you need anything else.', 'Reply here any time if something changes.'],
    es: ['Avísenos si necesita algo más.', 'Responda aquí cuando quiera si algo cambia.'],
  },
};

export const replyText = (rng: Random, kind: ReplyKind, lang: Lang): string => pickText(rng, REPLIES[kind], lang);

/** A patient's pick from slots, or a short yes. */
export const yesText = (rng: Random, lang: Lang): string => pickText(rng, REPLIES.thanks, lang);

const WORKFLOW: Record<string, Pair> = {
  recall: {
    en: ['Hi {first_name}, your next cleaning is due. Reply here and we will find a time that works for you. Reply STOP to opt out.'],
    es: ['Hola {first_name}, ya le toca su próxima limpieza. Responda aquí y buscaremos un horario que le convenga. Responda STOP para no recibir más mensajes.'],
  },
  treatment: {
    en: ['Hi {first_name}, we are following up on the visit we recommended. Reply if you would like to schedule it. Reply STOP to opt out.'],
    es: ['Hola {first_name}, le damos seguimiento a la visita que le recomendamos. Responda si desea agendarla. Responda STOP para no recibir más mensajes.'],
  },
  balance: {
    en: ['Hi {first_name}, a reminder that there is a balance on your account. Reply here if you have a question. Reply STOP to opt out.'],
    es: ['Hola {first_name}, le recordamos que hay un saldo en su cuenta. Responda aquí si tiene alguna pregunta. Responda STOP para no recibir más mensajes.'],
  },
  reactivation: {
    en: ['Hi {first_name}, it has been a while since we saw you. Reply to book a visit. Reply STOP to opt out.'],
    es: ['Hola {first_name}, hace tiempo que no le vemos. Responda para agendar una visita. Responda STOP para no recibir más mensajes.'],
  },
  no_show: {
    en: ['Hi {first_name}, we missed you at your visit. Reply here and we will find a new time. Reply STOP to opt out.'],
    es: ['Hola {first_name}, le extrañamos en su visita. Responda aquí y buscaremos un nuevo horario. Responda STOP para no recibir más mensajes.'],
  },
  review: {
    en: ['Hi {first_name}, thanks for visiting us. How was your experience? Reply with a number from 1 to 5. Reply STOP to opt out.'],
    es: ['Hola {first_name}, gracias por visitarnos. ¿Cómo fue su experiencia? Responda con un número del 1 al 5. Responda STOP para no recibir más mensajes.'],
  },
};

export function workflowText(rng: Random, kind: CadenceKind, lang: Lang, firstName: string): string {
  const pair = WORKFLOW[kind] ?? (WORKFLOW.recall as Pair);
  return pickText(rng, pair, lang).replace('{first_name}', firstName);
}

/** What a patient answers to a workflow text. */
export const workflowReply = (rng: Random, lang: Lang): string => pickText(rng, ASKS.recall as Pair, lang);

const FILL: Record<'offer' | 'booked', Pair> = {
  offer: {
    en: ['An earlier time opened: {label}. Reply YES to take it.'],
    es: ['Se abrió un horario más pronto: {label}. Responda SÍ para tomarlo.'],
  },
  booked: { en: ["You're booked for {label}."], es: ['Su cita quedó para {label}.'] },
};
export const fillMessage = (kind: 'offer' | 'booked', lang: Lang, label: string): string => (FILL[kind][lang][0] as string).replace('{label}', label);
export const fillYes = (lang: Lang): string => (lang === 'es' ? 'SÍ' : 'YES');

const ONLINE: Pair = {
  en: ['Reserved {label} for 10 minutes. Reply YES here to confirm.'],
  es: ['Reservé {label} por 10 minutos. Responda SÍ aquí para confirmar.'],
};
export const onlineHold = (lang: Lang, label: string): string => (ONLINE[lang][0] as string).replace('{label}', label);

const CALL: Record<'greeting' | 'voicemail' | 'goodbye', Pair> = {
  greeting: { en: ['Thank you for calling. This is the virtual assistant. How can I help?'], es: ['Gracias por llamar. Soy el asistente virtual. ¿En qué puedo ayudarle?'] },
  voicemail: {
    en: ['Hi, this is a message for the office. Please call me back when you can.', 'Hello, I am calling about my appointment. Please return my call.'],
    es: ['Hola, es un mensaje para el consultorio. Por favor devuélvame la llamada.', 'Hola, llamo por mi cita. Por favor devuélvame la llamada.'],
  },
  goodbye: { en: ['Thank you for calling. Goodbye.'], es: ['Gracias por llamar. Hasta luego.'] },
};
export const callGreeting = (lang: Lang): string => (CALL.greeting[lang][0] as string);
export const callGoodbye = (lang: Lang): string => (CALL.goodbye[lang][0] as string);
export const voicemailText = (rng: Random, lang: Lang): string => pickText(rng, CALL.voicemail, lang);
