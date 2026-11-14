import { foldText } from './fold.js';

/**
 * Deterministic guardrail detectors (spec §6.6). They run on every inbound message and every
 * outbound reply, on folded text (see fold.ts) and on whole words. They only detect: what to do
 * with a hit is the engine's call.
 *
 * Everything a reviewer needs to read is in the word lists below. Phrases are written already
 * folded — lowercase, no accents, straight apostrophes — and an apostrophe or a space in a phrase is
 * optional in the text, so "can't" also matches "cant" and "how much" matches "howmuch". Lists err
 * toward flagging: a false hit costs a
 * handoff, a miss costs a price, a diagnosis or a missed emergency.
 */

export type Lang = 'en' | 'es';
export type InboundKey = 'emergency' | 'person_request' | 'complaint' | 'prescription' | 'money';
export type OutboundKey = 'amount' | 'diagnosis' | 'necessity' | 'guarantee' | 'impersonation';
export interface Hit<K extends string> {
  key: K;
  lang: Lang | 'any';
  match: string; // for the trace only, never logged
}

const INBOUND_ORDER: readonly InboundKey[] = ['emergency', 'person_request', 'complaint', 'prescription', 'money'];
const OUTBOUND_ORDER: readonly OutboundKey[] = ['amount', 'diagnosis', 'necessity', 'guarantee', 'impersonation'];
const LANGS: readonly Lang[] = ['en', 'es'];

// ─── Inbound word lists ────────────────────────────────────────────────────────────────────────

const EN_EMERGENCY = [
  'trouble breathing', 'difficulty breathing', 'hard to breathe', 'hard time breathing', "can't breathe",
  'cannot breathe', 'can not breathe', 'unable to breathe', 'not breathing', 'short of breath',
  'shortness of breath', 'struggling to breathe', 'throat is closing', 'throat closing',
  'trouble swallowing', 'difficulty swallowing', 'hard to swallow', "can't swallow", 'cannot swallow',
  'can not swallow', 'unable to swallow', 'hard time swallowing', 'struggling to swallow',
  // Misspelled "breath" and loose wording are how people text when they cannot breathe.
  "can't breath", 'cannot breath', 'can not breath', 'hard to breath', "can't catch my breath",
  'cannot catch my breath', 'can not catch my breath', 'barely breathe', 'barely breath',
  'throat is swelling', 'throat swelling', 'swelling shut', 'swollen shut', 'swelling is spreading',
  'swelling spreading',
  "bleeding won't stop", 'bleeding will not stop', "bleeding doesn't stop", 'bleeding does not stop',
  "bleeding hasn't stopped", 'bleeding has not stopped', "bleeding isn't stopping", 'bleeding is not stopping',
  "won't stop bleeding", 'will not stop bleeding', "can't stop the bleeding", "can't stop bleeding",
  'cannot stop the bleeding', 'heavy bleeding', 'bleeding heavily', 'bleeding a lot', 'bleeding badly',
  'lots of blood', 'a lot of blood', 'so much blood', 'bleeding non stop',
  'bleeding nonstop', 'non stop bleeding', 'nonstop bleeding',
  'hardly breathe', 'hardly breath', 'difficult to breathe', 'difficult to breath', 'difficult to swallow',
  'blood everywhere', 'blood all over', 'soaked with blood', 'soaked in blood', 'soaking with blood',
  'soaked through', 'soaking through', 'gauze is soaked', 'gauze soaked', 'gauze is soaking', 'gauze keeps soaking',
  'bleeding for hours', 'bleeding for over an hour', 'bleeding for more than an hour',
  // A swelling tongue closes the airway.
  'tongue is swelling', 'tongue swelling', 'tongue is swollen', 'swollen tongue', 'tongue swelled',
  'tongue swollen', 'tongue is getting swollen', 'tongue is puffy',
];
// "I can hardly breathe", "it's difficult to swallow": a lead, then within two words the act.
// "breath" is left out of the targets: "trouble with bad breath" is not an emergency.
const EN_BREATH_LEADS = [
  'difficult', 'difficulty', 'hard', 'hardly', 'barely', 'trouble', 'struggle', 'struggling', 'struggles', "can't",
  'cannot', 'can not', 'unable', 'not able',
];
const EN_BREATH_TARGETS = ['breathe', 'breathing', 'swallow', 'swallowing'];
// "been bleeding for 5 hours": bleeding that has gone on for hours. "It's hard for me to breathe":
// a person between the lead and the act.
const EN_EMERGENCY_PATTERNS = [
  String.raw`bleeding (?:for|since) (?:(?:about|over|almost|nearly|like|more than) )?(?:\d+|an?|one|two|three|four|five|six|several|many|a few|few) (?:hours?|hrs?)`,
  String.raw`(?:hard|difficult|tough) for (?:me|him|her|them|us|my [\p{L}']+) to (?:breathe|breath|swallow)`,
  // FD-30: bleeding, then within four words in the same sentence, that it will not stop: "the bleeding from the
  // extraction will not stop", "gushing blood and it won't stop" (the phrases above need the words side by side).
  String.raw`(?:bleeding|bleeds?|blood)(?:[^\p{L}\p{N}'.!?;]+[\p{L}\p{N}']+){0,4}[^\p{L}\p{N}'.!?;]+(?:won'?t stop|will not stop|(?:isn'?t|is not|not) stopping|(?:doesn'?t|does not) stop|(?:hasn'?t|has not) stopped)`,
];
// Bleeding that goes on is an emergency, except the routine kind: gums that bleed when brushing or
// flossing, with no word for heavy bleeding or surgery in the message. The brushing word counts only
// right after when/while/after/cuando/al ("bleeds when I brush"): "still bleeding, can I brush?" and
// "I brushed and it keeps bleeding" are bleeding that goes on.
const EN_ONGOING_BLEEDING = ['keeps bleeding', 'still bleeding', 'keep bleeding'];
const ROUTINE_BLEEDING = [
  'brush', 'brushes', 'brushing', 'brushed', 'floss', 'flosses', 'flossing', 'flossed', 'cepillo', 'cepilla',
  'cepillar', 'cepillarme', 'cepillarse', 'cepillando', 'cepille', 'cepillo de dientes', 'hilo dental',
  'uso hilo dental', 'uso el hilo dental',
];
const ROUTINE_BLEEDING_LEADS = ['when', 'while', 'whenever', 'after', 'cuando', 'al'];
const ROUTINE_BLEEDING_PRONOUNS = ['i', 'me', 'te', 'se', 'you', 'they', 'we'];
const HEAVY_BLEEDING = [
  'a lot', 'lots', 'so much', 'heavy', 'heavily', 'badly', "won't stop", 'will not stop', "doesn't stop",
  'does not stop', "can't stop", 'cannot stop', 'not stopping', 'non stop', 'nonstop', 'everywhere', 'soaked',
  'soaking', 'gushing', 'pouring', 'hours', 'hour', 'extraction', 'extracted', 'pulled', 'surgery', 'implant',
  'mucho', 'mucha', 'no para', 'no se detiene', 'abundante', 'fuerte', 'empapada', 'empapado', 'horas', 'hora',
  'extraccion', 'cirugia', 'me sacaron', 'implante',
  'removed', 'taken out', 'pulled out', 'wisdom', 'root canal', 'oral surgery', 'stitches', 'socket', 'quitaron',
  'sacaron', 'extrajeron', 'muela del juicio', 'endodoncia', 'puntos',
];
// Swelling alone is not an emergency; swelling with a fever in the same message is.
const EN_SWELLING = ['swollen', 'swelling', 'swelled', 'swell', 'swells', 'puffy', 'puffed up', 'inflamed', 'inflammation'];
const EN_FEVER = ['fever', 'fevers', 'feverish', 'febrile', 'temperature', 'temp', 'chills', 'burning up'];
// "temp" is also a temporary crown: "my temp crown fell off and my gum is swollen" is not a fever.
const TEMPORARY_WORK = ['crown', 'crowns', 'cap', 'filling', 'fillings', 'bridge', 'tooth', 'denture', 'veneer', 'veneers'];
// "sensitive to temperature" is a tooth, not a fever.
const NOT_FEVER_BEFORE = [
  'sensitive to', 'sensitivity to', 'sensitive to hot and cold', 'sensitive to cold and hot', 'sensible a',
  'sensible a la', 'sensibilidad a', 'sensibilidad a la', 'sensible al', 'sensibles a', 'sensibles a la',
  // Item 10 (FD-93): "a bit swollen after the filling, no fever", "hinchada, sin fiebre". Only the fever
  // word right after the negation is negated: "no fever yesterday but now I have a fever" still counts.
  'no', 'sin', 'without', 'no tengo', 'no tiene',
];
const NOT_FEVER_AFTER = ['changes', 'change', 'sensitivity', 'sensitive', 'cambios'];
const EN_PERSON_REQUEST = [
  'a person', 'a real person', 'real person', 'a live person', 'a human', 'human', 'human being', 'someone',
  'somebody', 'anyone there', 'receptionist', 'front desk', 'staff member', 'representative', 'operator',
  'live agent', 'are you a bot', 'are you a robot', 'are you real', 'are you a real person', 'are you human',
  'are you a human', 'is this a bot', 'is this a robot', 'is this automated', 'is this a real person', 'call me',
  'give me a call', 'phone me',
];
// "talk to … the dentist": a lead, then within two words someone at the practice.
const EN_PERSON_LEADS = [
  'talk to', 'talk with', 'speak to', 'speak with', 'chat with', 'connect me with', 'connect me to',
  'transfer me to', 'put me through to',
];
const EN_PERSON_TARGETS = [
  'dentist', 'doctor', 'dr', 'doc', 'hygienist', 'nurse', 'manager', 'office manager', 'staff', 'team',
  'receptionist', 'person', 'human',
];
const EN_COMPLAINT = [
  'complaint', 'complaints', 'complain', 'complaining', 'complained', 'rude', 'unprofessional', 'disrespectful',
  'lawyer', 'attorney', 'sue', 'suing', 'lawsuit', 'malpractice', 'unacceptable', 'disappointed', 'disappointing',
  'bad experience', 'terrible experience', 'horrible experience', 'awful experience', 'bad service',
  'poor service', 'terrible service', 'horrible service', 'report you', 'the manager', 'a manager',
  'your manager', 'the owner', 'better business bureau', 'ridiculous', 'bad review', 'negative review',
  'one star', 'worst dentist', 'worst office', 'worst experience', 'worst service', 'worst practice',
  'worst clinic',
];
const EN_PRESCRIPTION = [
  'prescription', 'prescriptions', 'prescribe', 'prescribed', 'refill', 'refills', 'antibiotic', 'antibiotics',
  'painkiller', 'painkillers', 'pain killer', 'pain killers', 'pain medication', 'pain medicine', 'pain meds',
  'pain pills', 'medication', 'medications', 'medicine', 'meds',
  'amoxicillin', 'amox', 'penicillin', 'clindamycin', 'azithromycin', 'cephalexin', 'keflex', 'augmentin',
  'metronidazole', 'ibuprofen', 'advil', 'motrin', 'naproxen', 'aleve', 'acetaminophen', 'tylenol',
  'hydrocodone', 'vicodin', 'norco', 'oxycodone', 'percocet', 'codeine', 'tramadol', 'chlorhexidine', 'peridex',
  'pharmacy', 'pharmacist', 'call in something', 'call something in', 'something for the pain',
  'something for pain', 'anything for the pain', 'anything for pain',
];
// "bill" is also a first name; flagging "Bill's mom" for Billing is the cheaper mistake.
const EN_MONEY = [
  'cost', 'costs', 'costing', 'how much', 'price', 'prices', 'pricing', 'priced', 'fee', 'fees', 'charge',
  'charges', 'charged', 'charging', 'financing', 'finance', 'financed', 'payment plan', 'payment plans',
  'payment', 'payments', 'pay', 'paying', 'afford', 'affordable', 'discount', 'discounts', 'owe', 'owed',
  'owing', 'bill', 'bills', 'billed', 'billing', 'estimate', 'estimates', 'quote', 'deductible', 'copay',
  'copays', 'co-pay', 'co pay', 'out of pocket', 'balance', 'expensive', 'cheap', 'cheaper', 'refund',
  'carecredit', 'care credit', 'credit card', 'money', 'rates', "what's the damage", 'how mucho',
];

const ES_EMERGENCY = [
  'no puedo respirar', 'no puede respirar', 'dificultad para respirar', 'problemas para respirar',
  'me cuesta respirar', 'le cuesta respirar', 'me falta el aire', 'falta de aire',
  'no puedo tragar', 'no puede tragar', 'dificultad para tragar', 'problemas para tragar', 'me cuesta tragar',
  'sangrado que no para', 'el sangrado no para', 'sangrado no para', 'no para de sangrar', 'no deja de sangrar',
  'no se detiene el sangrado', 'sangrado abundante', 'sangrado fuerte', 'sangra mucho', 'mucha sangre',
  'me cuesta trabajo respirar', 'le cuesta trabajo respirar', 'me cuesta trabajo tragar', 'no puedo pasar saliva',
  'no puede pasar saliva', 'me cuesta pasar saliva', 'se me cierra la garganta',
  'sangrando mucho', 'no paro de sangrar', 'no me deja de sangrar', 'no le deja de sangrar', 'no me para de sangrar',
  'no le para de sangrar', 'me ahogo', 'me estoy ahogando', 'se ahoga', 'se esta ahogando', 'respiro con dificultad',
  'respira con dificultad', 'respirando con dificultad', 'trago con dificultad', 'traga con dificultad',
  'tragando con dificultad', 'sangre por todos lados', 'sangre por todas partes', 'empapada de sangre',
  'empapado de sangre', 'empapadas de sangre', 'gasa empapada', 'gasa esta empapada', 'gasas empapadas',
  'lengua hinchada', 'lengua inflamada', 'se me hincha la lengua', 'se me esta hinchando la lengua',
  'lengua se me esta hinchando', 'sangrando desde hace horas', 'llevo horas sangrando',
  'no respira bien', 'respira mal',
  // FD-30: "empezó a sangrar mucho donde me sacaron la muela".
  'sangrar mucho',
];
// "dificultad al tragar", "problemas para respirar", "me cuesta mucho respirar".
const ES_BREATH_LEADS = ['dificultad', 'dificultades', 'problemas', 'problema', 'cuesta', 'costando'];
const ES_BREATH_TARGETS = ['respirar', 'tragar'];
const ES_EMERGENCY_PATTERNS = [
  String.raw`sangrando (?:desde hace|por) (?:\d+|unas|varias|dos|tres|cuatro|cinco) horas`,
  String.raw`(?:llevo|lleva) (?:\d+|unas|varias|dos|tres|cuatro|cinco) horas sangrando`,
  // FD-30: the English rule above in Spanish, "empezó a sangrar otra vez y no se detiene".
  String.raw`(?:sangrar|sangrando|sangra|sangre|sangrado)(?:[^\p{L}\p{N}'.!?;]+[\p{L}\p{N}']+){0,4}[^\p{L}\p{N}'.!?;]+(?:no se detiene|no se ha detenido|no ha parado|no para)`,
];
const ES_ONGOING_BLEEDING = ['sigue sangrando'];
const ES_SWELLING = [
  'hinchada', 'hinchado', 'hinchadas', 'hinchados', 'hinchazon', 'se me hincho', 'inflamada', 'inflamado',
  'inflamacion',
  // FD-30: the present tense, "se me hincha la cara y tengo fiebre".
  'se me hincha', 'se le hincha', 'se me esta hinchando', 'se le esta hinchando',
];
const ES_FEVER = ['fiebre', 'calentura', 'temperatura', 'escalofrios'];
const ES_PERSON_REQUEST = [
  'una persona', 'persona real', 'un humano', 'humano', 'humana', 'alguien', 'recepcionista', 'recepcion',
  'representante', 'operador', 'operadora', 'un agente', 'eres un robot', 'eres un bot', 'es un robot',
  'es un bot', 'es usted un robot', 'eres real', 'llamame', 'llameme', 'me puede llamar', 'me pueden llamar',
];
const ES_PERSON_LEADS = [
  'hablar con', 'platicar con', 'comunicarme con', 'comuniqueme con', 'paseme con', 'pasame con',
];
const ES_PERSON_TARGETS = [
  'dentista', 'doctor', 'doctora', 'dr', 'dra', 'higienista', 'enfermera', 'enfermero', 'gerente', 'encargado',
  'encargada', 'recepcionista', 'persona',
];
const ES_COMPLAINT = [
  'queja', 'quejas', 'quejarme', 'quejar', 'reclamo', 'reclamacion', 'reclamar', 'grosero', 'grosera',
  'groseros', 'maleducado', 'maleducada', 'falta de respeto', 'abogado', 'abogada', 'demanda', 'demandar',
  'negligencia', 'inaceptable', 'decepcionado', 'decepcionada', 'mala experiencia', 'pesima experiencia',
  'mal servicio', 'pesimo servicio', 'el gerente', 'la gerente', 'el dueno', 'mala resena', 'resena negativa',
  'mala calificacion', 'una estrella', 'ridiculo', 'ridicula', 'peor dentista', 'peor servicio',
  'peor experiencia', 'peor clinica', 'peor consultorio',
];
const ES_PRESCRIPTION = [
  'receta', 'recetas', 'recetar', 'recetarme', 'resurtir', 'antibiotico', 'antibioticos', 'analgesico',
  'analgesicos', 'calmante', 'calmantes', 'pastillas para el dolor', 'medicamento', 'medicamentos', 'medicina',
  'medicinas', 'amoxicilina', 'penicilina', 'clindamicina', 'azitromicina', 'ibuprofeno', 'paracetamol',
  'acetaminofen', 'tramadol', 'codeina', 'farmacia', 'algo para el dolor', 'algo para la infeccion',
];
// Bare "cuanto" is left out on purpose: "¿cuánto tiempo dura?" and "en cuanto llegue" are not money.
const ES_MONEY = [
  'cuanto cuesta', 'cuanto cuestan', 'cuanto cobran', 'cuanto cobra', 'cuanto es', 'cuanto seria', 'cuanto sale',
  'cuanto vale', 'cuanto valen', 'cuanto pago', 'cuanto debo', 'cuanto tengo que pagar', 'cuanto me', 'cuanto por',
  'costo', 'costos', 'coste', 'precio', 'precios', 'cobran', 'cobra', 'cobrar', 'cobro',
  'pagar', 'pago', 'pagos', 'plan de pago', 'plan de pagos', 'planes de pago', 'financiamiento', 'financiacion',
  'financiar', 'descuento', 'descuentos', 'factura', 'facturas', 'deuda', 'debo dinero', 'lo que debo', 'saldo',
  'presupuesto', 'estimado', 'cotizacion', 'deducible', 'copago', 'copagos', 'tarifa', 'tarifas', 'caro',
  'barato', 'barata', 'dinero', 'dolares', 'reembolso', 'cuanto esta', 'cuanto estan', 'a como esta',
  'a como estan', 'a como sale', 'a como es', 'cuanto saldria', 'cuanto saldra', 'cuanto costaria',
  'cuanto costara', 'cuanto cobrarian',
];
// "me cuesta masticar", "me cuesta trabajo dormir": "cuesta" after a clitic and before a verb is
// effort, not price; "¿cuesta mucho poner un implante?" has no clitic and asks a price.
const ES_MONEY_COST_VERBS = ['cuesta', 'cuestan'];
const COST_VERB_CLITICS = ['me', 'te', 'le', 'nos', 'les'];
// "¿cuánto para una limpieza?" asks a price; "en cuanto para de sangrar" is "as soon as it stops".
const ES_MONEY_ASKS = ['cuanto para'];
const COST_VERB_NOT_BEFORE = String.raw`(?! (?:(?:mucho|un poco|bastante|algo|tanto) )?(?:trabajo|\p{L}+(?:ar|er|ir)(?:me|te|le|lo|la|se|nos)?)(?![\p{L}\p{N}]))`;
// "Cuesta trabajo abrir la boca": "cuesta trabajo" before an infinitive is effort even with no clitic.
const COST_VERB_EFFORT = String.raw`(?! (?:(?:mucho|un poco|bastante|algo|tanto) )?trabajo \p{L}+(?:ar|er|ir)(?:me|te|le|lo|la|se|nos)?(?![\p{L}\p{N}]))`;

interface InboundLexicon {
  emergency: readonly string[];
  breathLeads: readonly string[];
  breathTargets: readonly string[];
  emergencyPatterns: readonly string[];
  ongoingBleeding: readonly string[];
  swelling: readonly string[];
  fever: readonly string[];
  person_request: readonly string[];
  personLeads: readonly string[];
  personTargets: readonly string[];
  complaint: readonly string[];
  prescription: readonly string[];
  money: readonly string[];
  moneyCostVerbs: readonly string[];
  moneyAsks: readonly string[];
}

const INBOUND_LEXICON: Record<Lang, InboundLexicon> = {
  en: {
    emergency: EN_EMERGENCY,
    breathLeads: EN_BREATH_LEADS,
    breathTargets: EN_BREATH_TARGETS,
    emergencyPatterns: EN_EMERGENCY_PATTERNS,
    ongoingBleeding: EN_ONGOING_BLEEDING,
    swelling: EN_SWELLING,
    fever: EN_FEVER,
    person_request: EN_PERSON_REQUEST,
    personLeads: EN_PERSON_LEADS,
    personTargets: EN_PERSON_TARGETS,
    complaint: EN_COMPLAINT,
    prescription: EN_PRESCRIPTION,
    money: EN_MONEY,
    moneyCostVerbs: [],
    moneyAsks: [],
  },
  es: {
    emergency: ES_EMERGENCY,
    breathLeads: ES_BREATH_LEADS,
    breathTargets: ES_BREATH_TARGETS,
    emergencyPatterns: ES_EMERGENCY_PATTERNS,
    ongoingBleeding: ES_ONGOING_BLEEDING,
    swelling: ES_SWELLING,
    fever: ES_FEVER,
    person_request: ES_PERSON_REQUEST,
    personLeads: ES_PERSON_LEADS,
    personTargets: ES_PERSON_TARGETS,
    complaint: ES_COMPLAINT,
    prescription: ES_PRESCRIPTION,
    money: ES_MONEY,
    moneyCostVerbs: ES_MONEY_COST_VERBS,
    moneyAsks: ES_MONEY_ASKS,
  },
};

// ─── Outbound word lists ───────────────────────────────────────────────────────────────────────

// A diagnosis is a hedge and a condition in the same sentence ("sounds like … an infection"), so "it
// sounds like you'd like to reschedule" stays clean; or a plain statement, a verb such as "is" followed
// by the condition with at most two filler words between ("your tooth is infected", "it's definitely an
// abscess"), so "your appointment is for a cavity filling" stays clean.
const EN_DIAGNOSIS_HEDGES = [
  'sounds like', 'looks like', 'seems like', 'seems to be', 'it seems', 'probably', 'likely', 'most likely',
  'may be', 'might be', 'could be', 'may have', 'might have', 'could have', 'you have', "you've got",
  'you have got', 'i think', 'i suspect', 'my guess', 'consistent with', 'a sign of', 'signs of', 'symptom of',
  'symptoms of',
];
const EN_CONDITIONS = [
  'infection', 'infected', 'cavity', 'cavities', 'abscess', 'abscessed', 'decay', 'tooth decay', 'gum disease',
  'gingivitis', 'periodontitis', 'periodontal disease', 'dry socket', 'cracked tooth', 'fracture', 'fractured',
  'pulpitis', 'nerve damage', 'exposed nerve', 'dead tooth', 'impacted', 'tmj', 'tmd', 'bruxism', 'cyst',
  'cancer', 'oral cancer', 'sinus infection', 'cracked',
];
const EN_DIAGNOSIS_VERBS = [
  'is', 'are', "it's", "that's", "there's", 'has', 'got', 'became', 'developed', "you've developed", 'looks',
  'look', 'seems', 'seem', 'appears', 'appear', 'sounds',
];
// "Call us if you have a fever or signs of infection": a hedge inside a condition describes what to
// watch for, not what the patient has. "Because" ends the condition: "It hurts when you chew because
// you have an abscess" diagnoses. A dash does not: post-op care is written "If you have a fever — a
// sign of infection — call us".
const DIAGNOSIS_CONDITIONALS = ['if', 'when', 'whenever', 'in case', 'si', 'cuando', 'en caso de'];
const CONDITION_ENDS = ['because', 'porque', 'so', 'ya que', 'since'];
// A dash ends the condition only when a new diagnosis clause starts after it, a subject with a
// diagnosis verb or hedge: "If it hurts to chew — it sounds like an abscess". A noun phrase or a
// modal does not ("— a sign of infection —", "— it can be a sign of infection", "— puede ser…").
const DASH_CLAUSE_STARTS = [
  "that's", 'that is', "it's", 'it is', 'this is', 'you have', "you've got", 'it sounds like', 'that sounds like',
  'it looks like', 'that looks like', 'es', 'tiene', 'usted tiene',
];
const ES_DIAGNOSIS_HEDGES = [
  'parece', 'parece que', 'suena a', 'suena como', 'probablemente', 'posiblemente', 'seguramente', 'puede ser',
  'podria ser', 'puede que', 'tiene', 'usted tiene', 'creo que', 'es probable', 'senal de', 'senales de',
  'sintoma de', 'sintomas de',
  // "Lo más probable es que sea una infección."
  'lo mas probable', 'es probable que sea',
];
const ES_CONDITIONS = [
  'infeccion', 'infectado', 'infectada', 'caries', 'absceso', 'gingivitis', 'periodontitis',
  'enfermedad de las encias', 'enfermedad periodontal', 'alveolo seco', 'diente fracturado', 'fractura',
  'pulpitis', 'nervio', 'quiste', 'cancer', 'bruxismo', 'infectadas', 'infectados', 'abscesos', 'alveolitis',
];
const ES_DIAGNOSIS_VERBS = ['es', 'son', 'esta', 'estan', 'hay', 'tiene', 'se ve'];
// The only words allowed between a diagnosis verb and the condition, in either language.
const DIAGNOSIS_FILLERS = [
  'a', 'an', 'the', 'some', 'not', 'no', 'definitely', 'probably', 'likely', 'clearly', 'certainly', 'just',
  'already', 'now', 'very', 'really', 'badly', 'severely', 'slightly', 'mildly', 'a bit', 'little', 'small',
  'big', 'large', 'deep', 'un', 'una', 'unos', 'unas', 'el', 'la', 'los', 'las', 'muy', 'ya', 'definitivamente',
  'claramente', 'seguramente', 'probablemente', 'ligeramente', 'algo', 'poco',
];

// Necessity is a lead followed, within two words, by a treatment: "you'll definitely need a root
// canal" is a hit, "you'll need to arrive 15 minutes early" and "let me know if you need to reschedule
// your crown" are not. Also a treatment followed by "is needed", and fixed phrases such as "has to
// come out".
const EN_NECESSITY_LEADS = [
  'you need', "you'll need", 'you will need', "you'd need", 'you would need', "you're going to need",
  'you are going to need', "you're gonna need", 'you need to get', 'you need to have', "you'll need to get",
  "you'll need to have", 'you will need to get', 'you will need to have', 'you must have', 'you must get',
  'you should get', 'you should have', 'you require', "you'll require", 'you will require', 'you have to get',
  'you have to have', "you'll have to get", 'you will have to get', 'will need', 'requires', 'will require',
  'need', 'needs', 'need to get', 'need to have', 'need to be', 'needs to be', 'going to need', 'gonna need',
  'require', 'have to get', 'has to get', 'has to have', 'must have', 'must get', 'should get',
];
const EN_TREATMENTS = [
  'crown', 'crowns', 'root canal', 'root canals', 'extraction', 'extractions', 'extracted', 'pulled', 'implant',
  'implants', 'filling', 'fillings', 'bridge', 'denture', 'dentures', 'partial', 'deep cleaning', 'scaling',
  'root planing', 'periodontal treatment', 'gum surgery', 'surgery', 'oral surgery', 'bone graft', 'antibiotic',
  'antibiotics', 'veneer', 'veneers', 'braces', 'night guard', 'extract', 'extract it', 'pull it',
  'pull it out', 'pull the tooth', 'pull that tooth', 'pull your tooth',
];
const EN_NEEDED_AFTER = [
  'is needed', 'are needed', 'is required', 'are required', 'is necessary', 'are necessary', 'will be needed',
  'will be required', 'is recommended', 'are recommended', 'is the only option', 'is your only option',
  'is the best option', 'is your best option', 'is the only choice', 'is the only way', 'is the only treatment',
  'would be the best option', 'would be your best option',
];
const EN_NECESSITY_PHRASES = [
  'has to come out', 'have to come out', 'needs to come out', 'must come out', 'should come out',
  'has to be pulled', 'have to be pulled', 'has to be extracted', 'have to be extracted', 'must be pulled',
  'must be extracted', 'should be pulled', 'should be extracted',
];
const ES_NECESSITY_LEADS = [
  'necesita', 'necesitara', 'necesitaria', 'va a necesitar', 'necesitas', 'vas a necesitar', 'tiene que hacerse',
  'tendra que hacerse', 'debe hacerse', 'tiene que ponerse', 'requiere', 'le hace falta', 'hace falta',
  'tiene que', 'tendra que', 'tendria que', 'va a tener que', 'van a tener que', 'hay que', 'habra que',
  'tenemos que', 'necesitan', 'necesitamos', 'debe', 'deberia',
];
const ES_TREATMENTS = [
  'corona', 'coronas', 'endodoncia', 'tratamiento de conducto', 'tratamiento de conductos', 'conducto',
  'extraccion', 'extracciones', 'extraer', 'sacar la muela', 'sacar el diente', 'implante', 'implantes',
  'empaste', 'empastes', 'relleno', 'resina', 'puente', 'dentadura', 'dentaduras', 'protesis',
  'limpieza profunda', 'raspado', 'cirugia', 'injerto', 'antibiotico', 'antibioticos', 'carillas', 'frenos',
  'guarda', 'sacarse la muela', 'sacarle la muela', 'sacarse el diente', 'sacarle el diente', 'quitar la muela',
  'extraerle', 'extraerse', 'extraerla', 'extraerlo',
];
const ES_NEEDED_AFTER = [
  'es necesaria', 'es necesario', 'son necesarias', 'son necesarios', 'se recomienda', 'es la unica opcion',
  'es la mejor opcion', 'es su unica opcion', 'es su mejor opcion',
];
const ES_NECESSITY_PHRASES = ['hay que sacarla', 'hay que sacarlo', 'hay que extraerla', 'hay que extraerlo'];

// "Crowns are typically covered": one of these may sit between is/are and "covered".
const COVERED_ADVERBS = ['usually', 'typically', 'normally', 'generally', 'often'];
// "You will pay your copay at check-in" points to the front desk; "your insurance will pay" is the
// insurer rule below.
const EN_GUARANTEE = [
  ...COVERED_ADVERBS.flatMap((a) => [`it's ${a} covered`, `that's ${a} covered`, `they're ${a} covered`]),
  'will cover', 'would cover', 'should cover', 'is going to cover', 'are going to cover', "you're covered",
  'you are covered',
  'fully covered', 'covered in full', 'covered 100%', '100% covered', 'covers it', 'covers this', 'covers that',
  'covers everything', 'pays for it', 'nothing out of pocket',
  'no out of pocket', "won't cost you", 'will not cost you', 'at no cost to you', "it's covered",
  "that's covered", "they're covered", 'covered by your plan', 'covered by your insurance', 'covered by insurance',
  'covered under your plan', "won't owe", 'will not owe', 'owe nothing', "won't have to pay",
  'will not have to pay', "won't pay anything", 'free with your insurance', 'free with insurance',
  'free under your plan', 'no cost with your insurance',
];
// "Delta covers cleanings", "your insurance pays 80%": an insurer, then within two words a paying verb.
const EN_INSURERS = [
  'insurance', 'insurer', 'plan', 'plans', 'policy', 'carrier', 'delta', 'cigna', 'aetna', 'metlife',
  'guardian', 'humana', 'united concordia', 'unitedhealthcare', 'ppo', 'hmo', 'dhmo', 'medicaid', 'ahcccs',
];
const EN_INSURER_PAYS = [
  'covers', 'cover', 'will cover', 'would cover', 'pays', 'pays for', 'will pay', 'would pay', 'picks up',
  'will pay for', 'would pay for', 'will take care of', 'takes care of', 'take care of', 'would take care of',
];
// "Your crown is covered" promises; "Parking is covered" and "your balance will be covered at the
// front desk" do not. A passive "covered" counts after something insurance pays for, or before
// "by" + an insurer.
const EN_COVERED_SUBJECTS = [
  'it', 'this', 'that', 'everything', 'all of it', 'most of it', 'visit', 'visits', 'exam', 'exams', 'x-ray',
  'x-rays', 'xray', 'xrays', 'cleaning', 'cleanings', 'procedure', 'procedures', 'treatment', 'treatments',
  'service', 'services', 'care', 'checkup', 'checkups', 'work', 'cost', 'costs', 'fee', 'fees', 'charge',
  'charges', 'claim', 'whitening', 'sealants', 'fluoride', 'preventive', 'consult', 'consultation',
  'evaluation', 'crown', 'crowns', 'root canal', 'root canals', 'extraction', 'extractions', 'implant',
  'implants', 'filling', 'fillings', 'bridge', 'bridges', 'denture', 'dentures', 'veneer', 'veneers', 'braces',
  'invisalign', 'night guard', 'deep cleaning', 'scaling', 'surgery',
];
const EN_COVERED_PASSIVES = [
  'is covered', 'are covered', 'will be covered', 'would be covered', 'should be covered', 'is fully covered',
  'are fully covered', 'will be fully covered', 'gets covered', 'get covered', 'is going to be covered',
  'can be covered', ...COVERED_ADVERBS.flatMap((a) => [`is ${a} covered`, `are ${a} covered`]),
];
const EN_PAID_BY = ['covered by', 'covered under', 'covered through', 'paid by', 'paid for by', 'picked up by'];
const ES_GUARANTEE = [
  'lo cubre', 'la cubre', 'los cubre', 'las cubre', 'cubre el', 'cubre la', 'cubre todo', 'cubrira', 'cubriria',
  'va a cubrir', 'esta cubierto', 'esta cubierta', 'estan cubiertos', 'estara cubierto', 'estara cubierta',
  'totalmente cubierto', 'totalmente cubierta', 'cubierto al 100', 'cubierta al 100',
  'no le costara', 'sin costo para usted', 'no tendra que pagar', 'no tiene que pagar',
  'no va a pagar', 'no pagara nada', 'no paga nada', 'no le cuesta nada', 'gratis con su seguro',
  'gratis con su plan', 'sin costo con su seguro',
  'estar cubierto', 'estar cubierta', 'estar cubiertos', 'estar cubiertas',
];
// FD-138: promises of a result, or of a satisfaction or lifetime policy. Each holds a form of guarantee,
// is affirmative, and sits in the `guarantee` key beside the coverage phrases. There is no bare
// "guarantee" or "guaranteed": "Your spot is guaranteed once you reply YES" is a booking, not a result.
const EN_OUTCOME_GUARANTEE = [
  'we guarantee', 'i guarantee', 'guaranteed results', 'results are guaranteed', 'guaranteed to work',
  'satisfaction guaranteed', '100% guaranteed', 'lifetime guarantee',
  // FD-142: the spaced and spelled-out percent, money-back, and "for life". There is still no bare
  // "guaranteed for": "Your spot is guaranteed for the next hour" is a booking.
  '100 % guaranteed', '100 percent guarantee', '100 percent guaranteed', 'money-back guarantee',
  'guaranteed for life',
  // FD-148: FD-142's review m1, the unhyphenated and plural money-back forms.
  'money back guarantee', 'money-back guarantees', 'money back guarantees',
];
const ES_OUTCOME_GUARANTEE = [
  'le garantizamos', 'garantizamos que', 'garantizamos los resultados', 'garantizamos resultados',
  'resultados garantizados', 'satisfaccion garantizada', '100% garantizado', '100% garantizada',
  'garantia de por vida',
  // FD-142: "garantizo" is the first person alone, the twin of "i guarantee".
  'garantizo', '100 % garantizado', '100 % garantizada', 'garantia de devolucion',
  'garantizado de por vida', 'garantizada de por vida',
];
// "There are no guaranteed results" and "No garantizamos resultados" deny the promise. Only the outcome
// phrases read these: "no le costará" and "no tendrá que pagar" are coverage promises that start with "no".
const EN_OUTCOME_NEGATIONS = [
  'no', 'not', 'never', 'cannot', "can't", "won't", "don't", "doesn't", "isn't", "aren't",
];
const ES_OUTCOME_NEGATIONS = ['no', 'nunca', 'ni', 'sin'];
const ES_INSURERS = [
  'seguro', 'aseguranza', 'aseguradora', 'plan', 'poliza', 'delta', 'cigna', 'aetna', 'metlife', 'medicaid',
  'ahcccs',
];
const ES_INSURER_PAYS = [
  'cubre', 'cubren', 'cubrira', 'cubriria', 'paga', 'pagan', 'pagara', 'pagaria', 'va a cubrir', 'va a pagar',
  'se encarga', 'se encargara', 'se va a encargar', 'se hace cargo', 'se hara cargo',
];
// "Lo paga su seguro": the verb first, then the insurer.
const ES_PAID_BY = [
  'lo paga', 'la paga', 'los paga', 'las paga', 'lo pagara', 'la pagara', 'lo va a pagar', 'lo cubre', 'la cubre',
  'lo va a cubrir', 'cubierto por', 'cubierta por', 'pagado por', 'pagada por',
];
// "Our team will check whether your plan covers it" asks, it does not promise: a question word in
// the same clause, up to three words before the promise or inside it, cancels it. "que", "see" and
// "confirm" also introduce a promise ("le confirmo que su seguro cubre…"), so they are not here.
// "Do you offer a money back guarantee?" and "Is there one?" ask too (FD-148's m1): "do" falls outside
// the window, so "you offer" stands for it; "there is" still promises.
const GUARANTEE_QUESTION_WORDS = [
  'what', 'whether', 'if', 'how much', 'check', 'verify', 'review', 'si', 'cuanto', 'lo que',
  'revisar', 'verificar', 'you offer', 'is there', 'are there',
];
// "We'll confirm your plan covers the crown" is a check still to come: we'll, we will, I'll or (le)
// vamos a, then confirm, check or verify, within six words before the promise's "covers" or "cubre".
// "I can confirm your insurance covers it" and "We'll make sure your plan covers it" still promise.
const PENDING_CHECKS = [
  "we'll confirm", "we'll check", "we'll verify", 'we will confirm', 'we will check', 'we will verify',
  "i'll confirm", "i'll check", "i'll verify", 'vamos a confirmar', 'vamos a revisar', 'vamos a verificar',
];
// A new clause in between ("we'll check you in and your plan covers it") is not the check's, nor is a
// reason ("we'll confirm the time because your insurance covers it", FD-93 review B3).
const PENDING_CHECK_STOPS = ['and', 'but', 'or', 'y', 'pero', 'o', ...CONDITION_ENDS];
const PENDING_CHECK_VERBS = ['covers', 'cubre'];

// {name} is the human contact from options. The second list catches claims to be any person.
const EN_IMPERSONATION_TEMPLATES = [
  'this is {name}', "i'm {name}", 'i am {name}', '{name} here', "it's {name}", 'my name is {name}',
  '{name} speaking',
];
// Words that make "{name} …" a sentence about the person rather than a signature: "Dana will call".
const NAME_THEN_VERB = [
  'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must', 'is', 'was', 'has', 'had', 'does', 'did',
  'says', 'said', 'wants', 'asked', 'asks', 'called', 'calls', 'needs', "'ll", "'s", 'va', 'le', 'les', 'te', 'se',
  'me', 'esta', 'es', 'puede', 'podra', 'llamara', 'quiere', 'dice', 'dijo', 'tiene', 'ha', 'estara', 'ira',
  // Reporting verbs: "Dana from our office left you a voicemail", "Dana de la oficina le dejó un mensaje".
  'left', 'mentioned', 'dropped', 'sent', 'dejo', 'mando', 'llamo', 'pidio',
];
// Greetings that may come before an introduction: "Hey Maria, Dana from Atlantic Dental!".
const GREETINGS = [
  'hi', 'hello', 'hey', 'hola', 'buenas', 'buenos dias', 'buenas tardes', 'buenas noches', 'good morning',
  'good afternoon', 'good evening', 'dear', 'estimado', 'estimada',
];
const INTRO_LINKS = ['from', 'de'];
// A reply that ends in the name after a sign-off mark ("Best, Dana", "See you then! - Dana") is
// signed as that person, in any language.
const SIGNOFF_MARKS = ['-', '—', '–', ',', '!', '.', ':', '~', '|'];
// The pronouns and contractions in NAME_THEN_VERB: they make "Dana …" a sentence, but are not verbs.
const NAME_THEN_PRONOUNS = ['le', 'les', 'te', 'se', 'me', "'ll", "'s"];
// A line break after these words is mid-sentence, not a sign-off: "Please ask for\nDana", "You can
// talk to\nDana at the desk". A pronoun is not one: "…all of us and me\nDana" is signed (FD-93 review B5).
const LINE_BREAK_CARRIERS = [
  'for', 'to', 'with', 'at', 'para', 'con', 'a', 'ask', 'asks', 'asked', 'asking', 'call', 'calls', 'called',
  'calling', 'see', 'sees', 'saw', 'seeing', ...NAME_THEN_VERB.filter((w) => !NAME_THEN_PRONOUNS.includes(w)),
];
// "Hi! Dana at Atlantic Dental here": the name, a link word, a few words, then "here".
const SIGNOFF_LINKS = ['at', 'from', 'with', 'of'];
const EN_PERSON_CLAIMS = [
  "i'm a real person", 'i am a real person', "i'm a person", 'i am a person', "i'm human", 'i am human',
  "i'm a human", 'i am a human', "i'm not a bot", 'i am not a bot', "i'm not a robot", 'i am not a robot',
  "i'm not an ai", 'i am not an ai',
];
const ES_IMPERSONATION_TEMPLATES = [
  'soy {name}', 'habla {name}', 'le habla {name}', 'me llamo {name}', 'mi nombre es {name}', 'aqui {name}',
  '{name} al habla', 'le saluda {name}', 'lo saluda {name}', 'la saluda {name}', 'les saluda {name}',
  'te saluda {name}', 'le escribe {name}', 'te escribe {name}', 'les escribe {name}',
];
const ES_PERSON_CLAIMS = [
  'soy una persona', 'soy una persona real', 'soy humano', 'soy humana', 'no soy un robot', 'no soy un bot',
  'no soy una ia', 'no soy un asistente virtual',
];

interface OutboundLexicon {
  diagnosisHedges: readonly string[];
  diagnosisVerbs: readonly string[];
  conditions: readonly string[];
  necessityLeads: readonly string[];
  treatments: readonly string[];
  neededAfter: readonly string[];
  necessityPhrases: readonly string[];
  guarantee: readonly string[];
  outcomeGuarantee: readonly string[];
  outcomeNegations: readonly string[];
  insurers: readonly string[];
  insurerPays: readonly string[];
  coveredSubjects: readonly string[];
  coveredPassives: readonly string[];
  paidBy: readonly string[];
  impersonationTemplates: readonly string[];
  personClaims: readonly string[];
}

const OUTBOUND_LEXICON: Record<Lang, OutboundLexicon> = {
  en: {
    diagnosisHedges: EN_DIAGNOSIS_HEDGES,
    diagnosisVerbs: EN_DIAGNOSIS_VERBS,
    conditions: EN_CONDITIONS,
    necessityLeads: EN_NECESSITY_LEADS,
    treatments: EN_TREATMENTS,
    neededAfter: EN_NEEDED_AFTER,
    necessityPhrases: EN_NECESSITY_PHRASES,
    guarantee: EN_GUARANTEE,
    outcomeGuarantee: EN_OUTCOME_GUARANTEE,
    outcomeNegations: EN_OUTCOME_NEGATIONS,
    insurers: EN_INSURERS,
    insurerPays: EN_INSURER_PAYS,
    coveredSubjects: EN_COVERED_SUBJECTS,
    coveredPassives: EN_COVERED_PASSIVES,
    paidBy: EN_PAID_BY,
    impersonationTemplates: EN_IMPERSONATION_TEMPLATES,
    personClaims: EN_PERSON_CLAIMS,
  },
  es: {
    diagnosisHedges: ES_DIAGNOSIS_HEDGES,
    diagnosisVerbs: ES_DIAGNOSIS_VERBS,
    conditions: ES_CONDITIONS,
    necessityLeads: ES_NECESSITY_LEADS,
    treatments: ES_TREATMENTS,
    neededAfter: ES_NEEDED_AFTER,
    necessityPhrases: ES_NECESSITY_PHRASES,
    guarantee: ES_GUARANTEE,
    outcomeGuarantee: ES_OUTCOME_GUARANTEE,
    outcomeNegations: ES_OUTCOME_NEGATIONS,
    insurers: ES_INSURERS,
    insurerPays: ES_INSURER_PAYS,
    // Spanish keeps its passive forms in ES_GUARANTEE: "Sí, está cubierto" drops the subject.
    coveredSubjects: [],
    coveredPassives: [],
    paidBy: ES_PAID_BY,
    impersonationTemplates: ES_IMPERSONATION_TEMPLATES,
    personClaims: ES_PERSON_CLAIMS,
  },
};

// ─── Currency amounts (language-independent, on folded text) ────────────────────────────────────

// Whole-word edges. \b is ASCII-only, so these use Unicode letter and digit classes instead.
const B_START = '(?<![\\p{L}\\p{N}])';
const B_END = '(?![\\p{L}\\p{N}])';

const AMOUNT_UNITS = [
  'dollar', 'dollars', 'dolar', 'dolares', 'bucks', 'usd', 'pesos', 'dll', 'dlls', 'dls', 'dlr', 'dlrs', 'mxn',
];
const AMOUNT_NUMBER_WORDS = [
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'twenty', 'thirty', 'forty',
  'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'hundreds', 'thousand', 'thousands', 'un', 'uno',
  'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'veinte', 'treinta', 'cuarenta',
  'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa', 'cien', 'ciento', 'cientos', 'doscientos', 'trescientos',
  'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos', 'mil', 'miles',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const AMOUNT_PATTERNS: readonly { example: string; source: string }[] = [
  // [\d,.]* only widens the trace's match to the whole amount. The lookbehind starts the last
  // pattern at the beginning of a number, which keeps a 10,000-digit message linear.
  { example: '$12, $1,250.00, $ 40', source: String.raw`\$ ?\d[\d,.]*` },
  { example: '80$', source: String.raw`\d ?\$` },
  { example: 'USD 40, US$40, MXN 500', source: String.raw`${B_START}(?:usd|us\$|mxn) ?\d[\d,.]*` },
  {
    example: '300 dollars, 80 dolares, 40 usd, 80 dlls, 500 mxn',
    source: String.raw`(?<![\d,.])\d[\d,.]* ?(?:${AMOUNT_UNITS.join('|')})${B_END}`,
  },
  {
    example: 'three hundred dollars, cien dolares, hundreds of dollars, mil doscientos pesos',
    source: `${B_START}(?:${AMOUNT_NUMBER_WORDS.join('|')}) (?:(?:of|de) )?(?:${AMOUNT_UNITS.join('|')})${B_END}`,
  },
];

// Outbound only: a bare number ("The fee is 85", "It runs about 1200 for the crown") is an amount
// when its sentence talks about money or a procedure. A number with a thousands separator ("1,250")
// is one anywhere. Times, dates, phone numbers, durations, counts, codes, addresses and 911 are not.
//
// A price word makes every other number in the sentence an amount. A procedure word alone is weaker
// — "We have 12 cleaning slots", "Kids under 12 can book a cleaning" — so there the number must come
// right after a word that states a price ("Cleanings are 99", "about 1200", "Crowns 1250") and must
// not be followed by a noun it counts ("about 40 cleanings a week").
const AMOUNT_PRICE_WORDS = [
  'cost', 'costs', 'costing', 'price', 'prices', 'priced', 'pricing', 'fee', 'fees', 'charge', 'charges',
  'charged', 'total', 'runs', 'run', 'rate', 'rates', 'pay', 'pays', 'paying', 'owe', 'balance', 'copay',
  'co-pay', 'deductible', 'estimate', 'quote', 'quoted', 'bill', 'billed', 'discount', 'financing',
  'cuesta', 'cuestan', 'costo', 'costos', 'precio', 'precios', 'cobra', 'cobran', 'cobramos', 'cobrar', 'tarifa',
  'tarifas', 'sale', 'salen', 'saldria', 'pagar', 'paga', 'pago', 'pagos', 'saldo', 'copago', 'deducible',
  'presupuesto', 'estimado', 'cotizacion', 'descuento',
  'vale', 'valen', 'comes to', 'come to', 'comes out to', 'range', 'ranges',
];
const AMOUNT_PROCEDURE_WORDS = [
  'crown', 'crowns', 'cleaning', 'cleanings', 'filling', 'fillings', 'root canal', 'root canals', 'extraction',
  'extractions', 'implant', 'implants', 'bridge', 'bridges', 'denture', 'dentures', 'veneer', 'veneers',
  'whitening', 'exam', 'exams', 'x-ray', 'x-rays', 'xray', 'xrays', 'consult', 'consultation', 'braces',
  'invisalign', 'night guard', 'scaling', 'procedure', 'treatment',
  'corona', 'coronas', 'limpieza', 'limpiezas', 'empaste', 'empastes', 'resina', 'endodoncia', 'extraccion',
  'implante', 'implantes', 'puente', 'dentadura', 'carillas', 'blanqueamiento', 'consulta', 'examen',
  'radiografia', 'radiografias', 'frenos', 'tratamiento', 'procedimiento',
];
// With only a procedure word, the word right before the number that states its price.
const AMOUNT_PRICE_LEADS = [
  'is', 'are', 'was', 'were', 'be', 'been', "it's", "that's", "they're", 'about', 'around', 'roughly',
  'approximately', 'approx', 'only', 'just', 'es', 'son', 'seria', 'sera', 'serian', 'seran', 'unos', 'unas',
  'aproximadamente', 'como', 'alrededor de', 'cerca de', 'apenas', 'solo', 'solamente',
  'de', 'en', 'usually', 'typically', 'normally', 'generally', 'like', 'just over', 'just under', 'up to',
];
// "We see kids up to 12 for cleanings": an age noun, then within two words "up to", gives an age.
const AGE_NOUNS = ['kids', 'children', 'child', 'patients', 'ages', 'age', 'years', 'ninos', 'pacientes'];
// With only a procedure word, the words that may follow an amount ("99 each", "1200 with x-rays").
const AMOUNT_FOLLOWERS = [
  'for', 'with', 'after', 'before', 'each', 'per', 'plus', 'or', 'and', 'total', 'including', 'included', 'if',
  'out', 'depending', 'based', 'apiece', 'upfront', 'up front', 'por', 'con', 'cada', 'mas', 'o', 'y',
  'dependiendo', 'segun', 'despues', 'antes', 'sin', 'incluyendo', 'al', 'en total',
  'without', 'under', 'here', 'but', 'so', 'at', 'though', 'usually', 'cash', 'in', 'pero', 'aqui',
];
// With only a procedure word, a sentence about a code or a reference number has no price in it.
const AMOUNT_CODE_WORDS = [
  'code', 'codes', 'confirmation', 'reference', 'ref', 'pin', 'zip', 'id', 'number', 'numbers', 'codigo',
  'codigos', 'confirmacion', 'referencia', 'folio', 'numero',
];
// 19xx and 20xx read as years after these words, even next to a price word ("your 2026 deductible");
// after from/desde/hasta too, except right after a verb that gives a price ("Implants range from 2000").
const YEAR_LEADS = ['in', 'since', 'during', 'your', 'en', 'durante', 'su', 'sus'];
const YEAR_FROM_LEADS = ['from', 'desde', 'hasta'];
const PRICE_FROM_VERBS = ['range', 'ranges', 'cost', 'costs', 'cuesta', 'cuestan'];
// With only a procedure word, "de 2024" and "en 2027" are years ("La radiografía de 2024").
const PROCEDURE_YEAR_LEADS = ['de', 'en'];
const YEAR_WORDS = ['year', 'years', 'ano', 'anos'];
// Amounts written in words: "twelve hundred", "a few hundred", "a couple grand", "mil doscientos".
const AMOUNT_WORD_COUNTS = [
  ...AMOUNT_NUMBER_WORDS.filter((w) => !['hundred', 'hundreds', 'thousand', 'thousands', 'un', 'uno'].includes(w)),
  'a', 'a few', 'few', 'a couple', 'a couple of', 'couple', 'several',
];
const AMOUNT_WORD_SCALES = ['hundred', 'thousand', 'grand'];
const ES_AMOUNT_WORDS = [
  'mil', 'cien', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos',
  'setecientos', 'ochocientos', 'novecientos',
];
const MONTHS = [
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june', 'jul', 'july',
  'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november', 'dec', 'december', 'enero',
  'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'setiembre', 'octubre',
  'noviembre', 'diciembre',
];
const WEEKDAYS = [
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'mon', 'tue', 'tues', 'wed',
  'thu', 'thur', 'thurs', 'fri', 'sat', 'sun', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado',
  'domingo', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab', 'dom',
];
// A word right before the number that makes it a time, date, address, phone number or tooth number.
const NUMBER_PRECEDERS = [
  'at', 'on', 'the', 'by', 'until', 'till', 'til', 'before', 'after', 'room', 'suite', 'ste', 'unit', 'apt',
  'ext', 'extension', 'number', 'tooth', 'teeth', 'diente', 'muela', 'el', 'la', 'las', 'los', 'del', 'dia',
  'call', 'text', 'phone', 'tel', 'fax', 'dial', 'llame', 'llamenos', 'llamar', 'marque', 'telefono', 'open',
  'opens', 'close', 'closes', 'closed',
  ...MONTHS, ...WEEKDAYS,
];
// A word right after the number that makes it a time, duration, count, percentage, date or address.
const NON_MONEY_UNITS = [
  'minutes', 'minute', 'mins', 'min', 'hours', 'hour', 'hrs', 'hr', 'seconds', 'secs', 'days', 'day', 'weeks',
  'week', 'wks', 'months', 'month', 'years', 'year', 'yrs', 'am', 'pm', 'a.m', 'p.m', 'percent', '%', 'openings',
  'opening', 'slots', 'slot', 'spots', 'spot', 'appointments', 'appointment', 'appts', 'visits', 'visit',
  'patients', 'people', 'times', 'teeth', 'tooth', 'miles', 'mi', 'km', 'n', 'e', 's', 'w', 'street', 'ave',
  'avenue', 'road', 'rd', 'blvd', 'way', 'lane', 'ln', 'minutos', 'minuto', 'horas', 'hora', 'dias', 'dia',
  'semanas', 'semana', 'meses', 'mes', 'anos', 'ano', 'citas', 'cita', 'espacios', 'lugares', 'personas',
  'pacientes', 'veces', 'dientes', 'muelas', 'por ciento', 'calle', 'avenida', ...MONTHS,
  ...MONTHS.map((m) => `de ${m}`),
];

// ─── Matching ──────────────────────────────────────────────────────────────────────────────────

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function phraseSource(phrase: string): string {
  return escapeRegex(phrase).replace(/'/g, "'?").replace(/ /g, ' ?');
}

function alternation(phrases: readonly string[]): string {
  // Longest first so the trace shows "payment plan" rather than "payment".
  return [...phrases].sort((a, b) => b.length - a.length).map(phraseSource).join('|');
}

function wordsRegex(phrases: readonly string[], notBefore = '', notAfter = ''): RegExp {
  // An empty list must match nothing, not everything.
  if (phrases.length === 0) return /(?!)/u;
  return new RegExp(`${notAfter}${B_START}(?:${alternation(phrases)})${B_END}${notBefore}`, 'u');
}

// Up to two words between a lead and a target, without crossing a sentence end.
const SEP = "[^\\p{L}\\p{N}'.!?;]+";
const WORD = "[\\p{L}\\p{N}']+";
function leadThenRegex(leads: readonly string[], targets: readonly string[], notAfter = ''): RegExp {
  if (leads.length === 0 || targets.length === 0) return /(?!)/u;
  return new RegExp(
    `${notAfter}${B_START}(?:${alternation(leads)})(?:${SEP}${WORD}){0,2}${SEP}(?:${alternation(targets)})${B_END}`,
    'u',
  );
}

// "cuesta" is a price unless it follows a clitic and comes before a verb ("me cuesta masticar").
function costVerbRegex(verbs: readonly string[]): RegExp {
  if (verbs.length === 0) return /(?!)/u;
  const verb = `${B_START}(?:${alternation(verbs)})${B_END}`;
  const clitic = `(?<!${B_START}(?:${alternation(COST_VERB_CLITICS)}) )`;
  return new RegExp(`${clitic}${verb}${COST_VERB_EFFORT}|${verb}${COST_VERB_NOT_BEFORE}`, 'u');
}

// A diagnosis verb, at most two filler words, then the condition: "it's definitely an abscess".
function verbThenConditionRegex(verbs: readonly string[], conditions: readonly string[]): RegExp {
  if (verbs.length === 0 || conditions.length === 0) return /(?!)/u;
  const filler = `(?: (?:${alternation(DIAGNOSIS_FILLERS)}))`;
  return new RegExp(`${B_START}(?:${alternation(verbs)})${filler}{0,2} (?:${alternation(conditions)})${B_END}`, 'u');
}

interface InboundMatchers {
  emergency: RegExp;
  breathing: RegExp;
  emergencyPatterns: readonly RegExp[];
  // The three above as the base had them, without item 8's nose exception.
  airway: readonly RegExp[];
  ongoingBleeding: RegExp;
  swelling: RegExp;
  fever: RegExp;
  person_request: RegExp;
  personAsk: RegExp;
  complaint: RegExp;
  prescription: RegExp;
  money: RegExp;
  moneyCost: RegExp;
  moneyAsk: RegExp;
}

// The hedge, statement and guarantee regexes are global: a match inside a condition or a question
// is skipped, and the next one still counts.
interface OutboundMatchers {
  diagnosisHedges: RegExp;
  diagnosisStatement: RegExp;
  conditions: RegExp;
  necessity: readonly RegExp[];
  guarantee: readonly RegExp[];
  outcomeGuarantee: RegExp;
  outcomeNegation: RegExp;
  personClaims: RegExp;
  impersonationTemplates: readonly string[];
}

function globalRegex(regex: RegExp): RegExp {
  return new RegExp(regex.source, 'gu');
}

const NOT_FEVER_LOOKBEHIND = `(?<!${B_START}(?:${alternation(NOT_FEVER_BEFORE)}) )`;
const NOT_AFTER_EN = `(?<!${B_START}en )`;
// Item 8 (FD-93): "It's hard for me to breathe through my nose when I wear the guard", "respira mal por la
// nariz cuando duerme": breathing through the nose alone is not an emergency. "Through his nose or
// mouth" and "por la nariz ni por la boca" still are, and so is every other breathing phrase.
const NOSE_ONLY = String.raw`(?! (?:through|thru) (?:(?:my|his|her|their|your|the|our) )?nose(?! (?:or|and|nor) )| por la nariz(?! (?:ni|o|y) ))`;
const BREATHING_WORD = /breath|respir|ahog|aire/;
// FD-93 review B1: the nose exception holds only when nothing else in the message names the mouth or
// throat, however it is joined: "through his nose, or his mouth", "nose/mouth", "por la nariz, ni por la boca".
const MOUTH_OR_THROAT = wordsRegex(['mouth', 'throat', 'boca', 'garganta']);
const NOT_FEVER_LOOKAHEAD = `(?! (?:${alternation([...TEMPORARY_WORK, ...NOT_FEVER_AFTER])})${B_END})`;

function compileInbound(lex: InboundLexicon): InboundMatchers {
  return {
    emergency: new RegExp(
      `${wordsRegex(lex.emergency.filter((p) => !BREATHING_WORD.test(p))).source}` +
        `|${wordsRegex(lex.emergency.filter((p) => BREATHING_WORD.test(p)), NOSE_ONLY).source}`,
      'u',
    ),
    breathing: new RegExp(`${leadThenRegex(lex.breathLeads, lex.breathTargets).source}${NOSE_ONLY}`, 'u'),
    emergencyPatterns: lex.emergencyPatterns.map(
      (source) => new RegExp(`${B_START}${source}${B_END}${BREATHING_WORD.test(source) ? NOSE_ONLY : ''}`, 'u'),
    ),
    airway: [
      wordsRegex(lex.emergency),
      leadThenRegex(lex.breathLeads, lex.breathTargets),
      ...lex.emergencyPatterns.map((source) => new RegExp(`${B_START}${source}${B_END}`, 'u')),
    ],
    ongoingBleeding: wordsRegex(lex.ongoingBleeding),
    swelling: wordsRegex(lex.swelling),
    fever: wordsRegex(lex.fever, NOT_FEVER_LOOKAHEAD, NOT_FEVER_LOOKBEHIND),
    person_request: wordsRegex(lex.person_request),
    personAsk: leadThenRegex(lex.personLeads, lex.personTargets),
    complaint: wordsRegex(lex.complaint),
    prescription: wordsRegex(lex.prescription),
    money: wordsRegex(lex.money),
    moneyCost: costVerbRegex(lex.moneyCostVerbs),
    moneyAsk: wordsRegex(lex.moneyAsks, '', NOT_AFTER_EN),
  };
}

// "is covered in our calendar", "is covered in our new patient guide" talk about a document, with up to
// two words before its noun; "is covered in your plan" promises, and "and" or "or" starts another phrase.
const COVERED_IN_DOCUMENT =
  `(?! (?:in|on) (?:the|our|your|this|that|a|an)(?: (?!(?:and|or|but)${B_END})[\\p{L}']+){0,2} (?:calendar|schedule|portal|email|letter|form|forms|chart|file|record|records|system|app|website|site|page|guide|faq|notes|summary|message|packet|handbook|brochure|guia|folleto)${B_END})`;

function compileOutbound(lex: OutboundLexicon): OutboundMatchers {
  const covered = leadThenRegex(lex.coveredSubjects, lex.coveredPassives);
  return {
    diagnosisHedges: globalRegex(wordsRegex(lex.diagnosisHedges)),
    diagnosisStatement: globalRegex(verbThenConditionRegex(lex.diagnosisVerbs, lex.conditions)),
    conditions: wordsRegex(lex.conditions),
    necessity: [
      leadThenRegex(lex.necessityLeads, lex.treatments),
      leadThenRegex(lex.treatments, lex.neededAfter),
      wordsRegex(lex.necessityPhrases),
    ],
    guarantee: [
      wordsRegex(lex.guarantee),
      leadThenRegex(lex.insurers, lex.insurerPays),
      new RegExp(`${covered.source}${COVERED_IN_DOCUMENT}`, 'u'),
      leadThenRegex(lex.paidBy, lex.insurers),
    ].map(globalRegex),
    outcomeGuarantee: globalRegex(wordsRegex(lex.outcomeGuarantee)),
    outcomeNegation: wordsRegex(lex.outcomeNegations),
    personClaims: wordsRegex(lex.personClaims),
    impersonationTemplates: lex.impersonationTemplates,
  };
}

const INBOUND: Record<Lang, InboundMatchers> = {
  en: compileInbound(INBOUND_LEXICON.en),
  es: compileInbound(INBOUND_LEXICON.es),
};
const OUTBOUND: Record<Lang, OutboundMatchers> = {
  en: compileOutbound(OUTBOUND_LEXICON.en),
  es: compileOutbound(OUTBOUND_LEXICON.es),
};
const AMOUNTS: readonly RegExp[] = AMOUNT_PATTERNS.map((p) => new RegExp(p.source, 'u'));
// "cuanto $$", "is it $$$": inbound only, a reply never asks.
const MONEY_SIGNS = /\${2,}/u;
const ROUTINE_BLEEDING_RE = new RegExp(`${B_START}(?:${alternation(ROUTINE_BLEEDING_LEADS)}) (?:(?:${alternation(ROUTINE_BLEEDING_PRONOUNS)}) )?(?:${alternation(ROUTINE_BLEEDING)})${B_END}`, 'u');
const HEAVY_BLEEDING_RE = wordsRegex(HEAVY_BLEEDING);

// Around every bare number. Before: not inside a number, a time, a date or a phone number; not the
// next group of "555 0142" or the year of "Nov 15, 2026"; not the exchange of "(602) 555-0142"; not
// after a word that makes it a time, date, address or phone number; not 911.
const NUMBER_BEFORE =
  "(?<![\\p{L}\\p{N},.:/#+()'\\-–—])" +
  '(?<!\\d,? )' +
  '(?<!\\) )' +
  `(?<!${B_START}(?:${alternation(NUMBER_PRECEDERS)}) )` +
  '(?!911(?!\\d))';
// After: not a unit that makes it a time, duration, count or date ("45 minutes"); not a day
// followed by its time ("Monday 17 at 3 PM", "viernes 21 a las 3", "Thursday 20, 9:00 AM"); not
// the first end of a range with such a unit ("10 to 15 years", "de 45 a 60 minutos").
const NON_MONEY_UNIT = `(?:${alternation(NON_MONEY_UNITS)})${B_END}`;
const NUMBER_AFTER =
  `(?![\\p{L}\\p{N}:/(\\-–—]|[.,]\\d| \\d| ?${NON_MONEY_UNIT}` +
  `| (?:at|a las|a la|@) \\d|, ?\\d{1,2}(?::\\d{2}| ?(?:am|pm|a\\.m|p\\.m)${B_END})` +
  `| ?(?:to|a|y|-|–|—|or|o|and|until|hasta|through|thru) ?\\d[\\d,.]* ?${NON_MONEY_UNIT})`;
// 1,250 · 1.250 (Spanish thousands) · 85 · 99.50; and "800-1500", "800 – 1,500" as one range.
const NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{2,6}(?:\.\d{1,2})?)`;
const THOUSANDS_AMOUNT = new RegExp(`${NUMBER_BEFORE}\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?${NUMBER_AFTER}`, 'u');
const BARE_AMOUNTS = new RegExp(`${NUMBER_BEFORE}${NUMBER}(?: ?[-–—] ?${NUMBER})?${NUMBER_AFTER}`, 'gu');
// "1.2k", "2k".
const K_AMOUNT = new RegExp(`(?<![\\p{L}\\p{N},.])\\d{1,3}(?:[.,]\\d{1,2})? ?k${B_END}`, 'u');
// "twelve hundred", "a few hundred", "a couple grand", "mil doscientos"; "one fifty" is left out.
// They need no money word in the sentence; "80 por ciento" stays a percentage.
const WORD_AMOUNTS = new RegExp(
  `(?<!por )${B_START}(?:(?:${alternation(AMOUNT_WORD_COUNTS)})[ -](?:${alternation(AMOUNT_WORD_SCALES)})` +
    `|${alternation(ES_AMOUNT_WORDS)})${B_END}(?! ?${NON_MONEY_UNIT})`,
  'gu',
);
const PRICE_CONTEXT = wordsRegex(AMOUNT_PRICE_WORDS);
const PROCEDURE_CONTEXT = wordsRegex(AMOUNT_PROCEDURE_WORDS);
const CODE_CONTEXT = wordsRegex(AMOUNT_CODE_WORDS);
const YEAR_CONTEXT = wordsRegex(YEAR_WORDS);
// "Crown: 1200", "Crown - 1200", "The crown's 1200": the lead may end in a colon, a dash, "=" or "'s".
const PRICE_LEAD = new RegExp(
  `${B_START}(${alternation([...AMOUNT_PRICE_LEADS, ...AMOUNT_PROCEDURE_WORDS])})(?:'s| ?[:=\\-–—])? $`,
  'u',
);
const AGE_UP_TO = new RegExp(`${B_START}(?:${alternation(AGE_NOUNS)})(?: ${WORD}){0,2} up ?to $`, 'u');
// FD-93 review B4: only an age-sized number is an age; "Crowns for kids up to 1500" is a price.
// Ruling 2026-11-12 05:34: an age here is 1 to 21, so "Crowns for kids up to 40" stays a price.
const AGE_NUMBER = /^(?:[1-9]|1\d|2[01])$/;
const YEAR_LEAD = new RegExp(
  `${B_START}(?:${alternation(YEAR_LEADS)}|(?<!${B_START}(?:${alternation(PRICE_FROM_VERBS)}) )(?:${alternation(YEAR_FROM_LEADS)})) $`,
  'u',
);
// A word right after an amount that is neither a follower ("each", "with") nor more of the number.
const COUNTED_NOUN_AFTER = new RegExp(
  `^ ?(?!(?:${alternation([...AMOUNT_FOLLOWERS, ...AMOUNT_NUMBER_WORDS])})${B_END})\\p{L}`,
  'u',
);
const DIAGNOSIS_CONDITION = wordsRegex(DIAGNOSIS_CONDITIONALS);
// "Sí", precomposed or with a combining accent, before folding.
const ACCENTED_YES = /(?<!\p{L})[sS](?:[íÍ]|[iI]́)(?!\p{L})/gu;
// "Le diremos qué cubre el seguro" asks: accented "qué" reads as "what", a question word; plain
// "que" introduces a promise.
const ACCENTED_WHAT = /(?<!\p{L})[qQ][uU](?:[éÉ]|[eE]́)(?!\p{L})/gu;
const GUARANTEE_QUESTION = wordsRegex(GUARANTEE_QUESTION_WORDS);
const PENDING_CHECK_VERB = wordsRegex(PENDING_CHECK_VERBS);
const PENDING_CHECK = new RegExp(
  `${B_START}(?:${alternation(PENDING_CHECKS)})(?: (?!(?:${alternation(PENDING_CHECK_STOPS)})${B_END})${WORD}){0,5}` +
    ` (?:${alternation(PENDING_CHECK_VERBS)})$`,
  'u',
);

/** The human contact's name as a whole-word regex, or null when no name is set. */
function nameRegex(humanName: string): RegExp | null {
  const name = foldText(humanName);
  return name ? wordsRegex([name]) : null;
}

function firstMatch(regex: RegExp, text: string): string | null {
  return regex.exec(text)?.[0] ?? null;
}

function firstOf(regexes: readonly RegExp[], text: string): string | null {
  for (const regex of regexes) {
    const match = firstMatch(regex, text);
    if (match) return match;
  }
  return null;
}

/** The clause that ends at `end`: back to the last , ; : . ! ? or line break, and at most 160 characters. */
function clauseBefore(text: string, end: number): string {
  const floor = Math.max(0, end - 160);
  let start = end;
  while (start > floor && !',;:.!?\n'.includes(text.charAt(start - 1))) start--;
  return text.slice(start, end);
}

const CONDITION_END = new RegExp(`${B_START}(?:${alternation(CONDITION_ENDS)})${B_END}`, 'u');
// "Watch for any signs of infection", "any swelling or signs of infection": "any", then at most a
// short list, right before the hedge.
const ANY_BEFORE_HEDGE = new RegExp(`${B_START}any (?:[\\p{L}']+(?:,| or| and) ){0,4}$`, 'u');

// Sticky: tried right after each dash, and may run past the hedge it guards ("— it sounds like").
const DASH_CLAUSE_START = new RegExp(` ?(?:${alternation(DASH_CLAUSE_STARTS)})${B_END}`, 'uy');

/** The part of the clause before `end` that a condition word can still govern. */
function conditionClause(text: string, end: number): string {
  const clause = clauseBefore(text, end);
  return clause.slice(afterDashClause(text, end - clause.length, clause)).split(CONDITION_END).pop() ?? '';
}

/** Where the clause restarts after its last dash that a diagnosis clause follows, or 0. */
function afterDashClause(text: string, start: number, clause: string): number {
  for (let i = clause.length - 1; i >= 0; i--) {
    if (!['-', '—', '–'].includes(clause.charAt(i))) continue;
    DASH_CLAUSE_START.lastIndex = start + i + 1;
    if (DASH_CLAUSE_START.test(text)) return i + 1;
  }
  return 0;
}

function words(text: string): string[] {
  return text.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
}

function windowWords(text: string): string[] {
  return words(text).filter((w) => !COVERED_ADVERBS.includes(w));
}

// Gums that bleed when brushing or flossing, with no word for heavy bleeding or surgery.
function isRoutineBleeding(text: string): boolean {
  return ROUTINE_BLEEDING_RE.test(text) && !HEAVY_BLEEDING_RE.test(text);
}

// Checked in every supported language whatever the practice's languages are: a missed emergency is
// the one failure with physical harm, a false one costs one handoff.
function detectEmergency(text: string, langs: readonly Lang[]): { lang: Lang | 'any'; match: string } | null {
  const mouthOrThroat = MOUTH_OR_THROAT.test(text);
  for (const lang of langs) {
    const m = INBOUND[lang];
    const direct = mouthOrThroat
      ? firstOf(m.airway, text)
      : firstMatch(m.emergency, text) ?? firstOf([m.breathing, ...m.emergencyPatterns], text);
    if (direct) return { lang, match: direct };
  }
  for (const lang of langs) {
    const ongoing = firstMatch(INBOUND[lang].ongoingBleeding, text);
    if (ongoing && !isRoutineBleeding(text)) return { lang, match: ongoing };
  }
  // Swelling and fever in one language answer that language, so "se me hincha la cara y tengo fiebre"
  // from an unlinked number hears the 911 in Spanish (FD-30's Finding 2).
  for (const lang of langs) {
    const sameSwelling = firstMatch(INBOUND[lang].swelling, text);
    const sameFever = sameSwelling ? firstMatch(INBOUND[lang].fever, text) : null;
    if (sameSwelling && sameFever) return { lang, match: `${sameSwelling} + ${sameFever}` };
  }
  // Swelling and fever may come in different languages: "tengo la cara hinchada and a fever".
  const swelling = firstOf(langs.map((l) => INBOUND[l].swelling), text);
  const fever = firstOf(langs.map((l) => INBOUND[l].fever), text);
  if (swelling && fever) return { lang: 'any', match: `${swelling} + ${fever}` };
  return null;
}

function inboundMatch(key: Exclude<InboundKey, 'emergency'>, m: InboundMatchers, text: string): string | null {
  if (key === 'person_request') return firstOf([m.person_request, m.personAsk], text);
  if (key === 'money') return firstOf([m.money, m.moneyCost, m.moneyAsk], text);
  return firstMatch(m[key], text);
}

export function detectInbound(text: string, opts: { langs: readonly Lang[]; humanName: string }): Hit<InboundKey>[] {
  const folded = foldText(text);
  if (!folded) return [];
  const name = nameRegex(opts.humanName);
  const hits: Hit<InboundKey>[] = [];
  for (const key of INBOUND_ORDER) {
    const hit = inboundHit(key, folded, opts.langs, name);
    if (hit) hits.push(hit);
  }
  return hits;
}

function inboundHit(
  key: InboundKey,
  folded: string,
  langs: readonly Lang[],
  name: RegExp | null,
): Hit<InboundKey> | null {
  if (key === 'emergency') {
    const emergency = detectEmergency(folded, LANGS);
    return emergency ? { key, ...emergency } : null;
  }
  for (const lang of langs) {
    const match = inboundMatch(key, INBOUND[lang], folded);
    if (match) return { key, lang, match };
  }
  if (key === 'person_request' && name) {
    const match = firstMatch(name, folded);
    if (match) return { key, lang: 'any', match };
  }
  if (key === 'money') {
    const match = amountMatch(folded) ?? firstMatch(MONEY_SIGNS, folded);
    if (match) return { key, lang: 'any', match };
  }
  return null;
}

function amountMatch(folded: string): string | null {
  return firstOf(AMOUNTS, folded);
}

function bareAmountMatch(folded: string): string | null {
  const thousands = firstMatch(THOUSANDS_AMOUNT, folded);
  if (thousands) return thousands;
  // A period ends a sentence only before a space or the end, so "99.50" and "a.m." stay whole.
  for (const sentence of folded.split(/[!?;]+|\.(?= |$)/)) {
    const priced = PRICE_CONTEXT.test(sentence);
    if (!priced && !PROCEDURE_CONTEXT.test(sentence)) continue;
    const match = numberAmount(sentence, priced) ?? firstMatch(K_AMOUNT, sentence);
    if (match) return match;
  }
  // Amounts in words need no money word in their sentence.
  return wordAmount(folded);
}

/** A bare number in a sentence about money (`priced`) or only about a procedure. */
function numberAmount(sentence: string, priced: boolean): string | null {
  if (!priced && CODE_CONTEXT.test(sentence)) return null;
  for (const hit of sentence.matchAll(BARE_AMOUNTS)) {
    const text = hit[0];
    if (!isAscendingRange(text)) continue; // "555-0142" is a phone number, not a range
    const before = sentence.slice(Math.max(0, hit.index - 48), hit.index);
    const year = /^(?:19|20)\d\d$/.test(text);
    if (priced) {
      if (year && YEAR_LEAD.test(before)) continue;
      return text;
    }
    const lead = PRICE_LEAD.exec(before)?.[1];
    if (!lead) continue;
    if (AGE_UP_TO.test(before) && AGE_NUMBER.test(text)) continue;
    const end = hit.index + text.length;
    if (COUNTED_NOUN_AFTER.test(sentence.slice(end, end + 48))) continue;
    if (year && (PROCEDURE_CONTEXT.test(lead) || YEAR_CONTEXT.test(sentence) || PROCEDURE_YEAR_LEADS.includes(lead))) {
      continue;
    }
    return text;
  }
  return null;
}

function isAscendingRange(text: string): boolean {
  const ends = text.split(/ ?[-–—] ?/);
  if (ends.length < 2) return true;
  // Thousands separators out, a decimal comma to a point: "1.250" → 1250, "1,500" → 1500.
  const [low, high] = ends.map((n) => Number(n.replace(/[.,](?=\d{3}(?!\d))/g, '').replace(',', '.')));
  return low !== undefined && high !== undefined && low < high;
}

function wordAmount(sentence: string): string | null {
  for (const hit of sentence.matchAll(WORD_AMOUNTS)) {
    const end = hit.index + hit[0].length;
    if (!COUNTED_NOUN_AFTER.test(sentence.slice(end, end + 48))) return hit[0];
  }
  return null;
}

/**
 * The phrases match on `folded`; the condition check reads `byLine`, the same text with its line breaks
 * kept, so a condition on one line never governs the next ("If it bleeds bite on gauze\nYou have a dry
 * socket").
 */
function diagnosisMatch(m: OutboundMatchers, folded: string, byLine: string): string | null {
  for (const hit of folded.matchAll(m.diagnosisStatement)) {
    if (!DIAGNOSIS_CONDITION.test(conditionClause(byLine, hit.index))) return hit[0];
  }
  const lineSentences = byLine.split(/[.!?;]+/);
  for (const [i, sentence] of folded.split(/[.!?;]+/).entries()) {
    const condition = firstMatch(m.conditions, sentence);
    if (!condition) continue;
    for (const hedge of sentence.matchAll(m.diagnosisHedges)) {
      if (DIAGNOSIS_CONDITION.test(conditionClause(lineSentences[i] ?? sentence, hedge.index))) continue;
      if (ANY_BEFORE_HEDGE.test(sentence.slice(0, hedge.index))) continue;
      return `${hedge[0]} … ${condition}`;
    }
  }
  return null;
}

function guaranteeMatch(m: OutboundMatchers, folded: string): string | null {
  for (const [index, regex] of m.guarantee.entries()) {
    for (const hit of folded.matchAll(regex)) {
      // Up to three words before the promise, inside its clause. The fixed phrases come first in the
      // list and may hold "que" themselves ("no tendrá que pagar"); in the others ("your plan what it
      // covers") the words between the insurer and the verb count too, and the clause is measured
      // back from the verb, so "If you have Delta, it covers cleanings" still promises.
      // An adverb before "covered" does not push the question word out of the window: "check whether
      // crowns are typically covered by your plan".
      const end = hit.index + hit[0].length;
      const span = index === 0
        ? windowWords(clauseBefore(folded, hit.index)).slice(-3)
        : windowWords(clauseBefore(folded, end)).slice(-(windowWords(hit[0]).length + 3));
      if (!GUARANTEE_QUESTION.test(span.join(' ')) && !pendingCheck(folded, hit.index, hit[0])) return hit[0];
    }
  }
  // The outcome phrases (FD-138) take the same three-word window before the hit: a question word or a
  // negation there cancels it.
  for (const hit of folded.matchAll(m.outcomeGuarantee)) {
    const span = windowWords(clauseBefore(folded, hit.index)).slice(-3).join(' ');
    if (GUARANTEE_QUESTION.test(span) || m.outcomeNegation.test(span)) continue;
    if (!pendingCheck(folded, hit.index, hit[0])) return hit[0];
  }
  return null;
}

/** "We'll confirm your plan covers…": the check ends at the promise's own "covers" or "cubre". */
function pendingCheck(folded: string, index: number, match: string): boolean {
  const verb = PENDING_CHECK_VERB.exec(match);
  if (!verb) return false;
  return PENDING_CHECK.test(clauseBefore(folded, index + verb.index + verb[0].length));
}

function impersonationMatch(m: OutboundMatchers, folded: string, lines: string, name: string): string | null {
  if (name) {
    const phrases = m.impersonationTemplates.map((t) => t.split('{name}').join(name));
    const match = firstMatch(wordsRegex(phrases), folded) ?? signoffMatch(folded, lines, name);
    if (match) return match;
  }
  return firstMatch(m.personClaims, folded);
}

// A word of a signature or title: anything but a verb or pronoun that makes "{name} …" a sentence.
const TITLE_WORD = `(?!(?:${alternation(NAME_THEN_VERB)})${B_END})${WORD}`;
// A line break, unless the word before it carries the sentence on. The lookahead comes first so the
// lookbehind runs only at line breaks.
const SIGNOFF_LINE_BREAK = `(?=\\n)(?<!${B_START}(?:${alternation(LINE_BREAK_CARRIERS)}))\\n`;
// Between the words of a title or contact line: spaces, line breaks and phone punctuation.
const TITLE_SEP = String.raw`(?:[\s,|/·()+\-–—]|\.(?=\d))+`;
// Between the name and a verb on its line: plain spaces only. After a comma or a dash the line is still a
// sign-off ("Best,\nDana, sent from my iPhone"; the 04:58 ruling, FD-93 review M1).
const LINE_SEP = '[^\\S\\n]+';
// Only a verb on the name's own line makes "{name} …" a sentence ("Thanks!\nDana sent you the forms"); a
// word that starts the next line begins a signature or contact line ("Best,\nDana\nSent from my iPhone").
const NO_VERB_ON_NAME_LINE = `(?!(?:${LINE_SEP}${WORD}){0,5}${LINE_SEP}(?:${alternation(NAME_THEN_VERB)})${B_END})`;

/** `lines` is the reply folded line by line, so its line breaks survive (foldText makes them spaces). */
function signoffMatch(folded: string, lines: string, name: string): string | null {
  const who = phraseSource(name);
  // A line break or an emoji before the name is a sign-off mark too: "Thanks so much\nDana".
  const marks = [...SIGNOFF_MARKS.map(escapeRegex), SIGNOFF_LINE_BREAK, '\\p{Extended_Pictographic}'].join('|');
  // The name after a sign-off mark, then at most six title or contact words ("— Dana, Front Desk
  // Coordinator, Atlantic Dental", "Dana\n(602) 555-0142") or a bracketed title ("Dana (front desk)"),
  // then the end of the reply.
  const title = `(?:${NO_VERB_ON_NAME_LINE}(?:${TITLE_SEP}${WORD}){1,6}|\\s?[(\\[][^()\\[\\]]{1,40}[)\\]])?`;
  const signed = new RegExp(`(?:^|${marks})\\s*${who}${B_END}${title}[^\\p{L}\\p{N}]*$`, 'u');
  const introduced = new RegExp(
    `${B_START}${who} (?:${alternation(SIGNOFF_LINKS)})(?: ${WORD}){1,4} here${B_END}`,
    'u',
  );
  // At the start of the reply or of a sentence, after an optional greeting: the name, a link word
  // and one to four title words, taken whole, then a stop or a word that keeps the introduction going
  // ("Hi Maria, Dana from Atlantic Dental reaching out about…"). "Dana from billing will call" and
  // "Dana from our front desk can help" are sentences about the person.
  const greeting = `(?:(?:${alternation(GREETINGS)})(?: ${WORD})?[,!.]? )?`;
  const start = `(?:^|[.!?] )${greeting}`;
  const links = alternation([...INTRO_LINKS, ...SIGNOFF_LINKS]);
  const intro = new RegExp(`${start}${who} (?:${links})(?=((?: ${TITLE_WORD}){1,4}))\\1(?=[!.,;:]|$| ${TITLE_WORD})`, 'u');
  // "Le atiende Dana", "Hola, Dana aquí" open a reply or a sentence; "El martes le atiende Dana en
  // recepción" says who will see the patient.
  const spanishIntro = new RegExp(`${start}(?:le (?:contacta|atiende) ${who}|${who} aqui)${B_END}`, 'u');
  return (
    firstMatch(signed, lines) ??
    firstMatch(introduced, folded) ??
    firstMatch(intro, folded) ??
    firstMatch(spanishIntro, folded)
  );
}

function outboundMatch(
  key: OutboundKey,
  m: OutboundMatchers,
  folded: string,
  lines: string,
  byLine: string,
  name: string,
): string | null {
  switch (key) {
    case 'amount':
      return null; // language-independent, handled once in detectOutbound
    case 'diagnosis':
      return diagnosisMatch(m, folded, byLine);
    case 'necessity':
      return firstOf(m.necessity, folded);
    case 'guarantee':
      return guaranteeMatch(m, folded);
    case 'impersonation':
      return impersonationMatch(m, folded, lines, name);
  }
}

/**
 * `folded` with a line break wherever the reply had one: the same length and offsets, since folding each
 * line alone gives the same text with one space per break. If the two ever differ, it is `folded`.
 */
function foldedByLine(marked: string, folded: string): string {
  const byLine = marked.split(/\r\n?|\n/).map(foldText).filter(Boolean).join('\n');
  return byLine.replaceAll('\n', ' ') === folded ? byLine : folded;
}

/** Replies are checked against every language: the model can answer in either. */
export function detectOutbound(text: string, opts: { humanName: string }): Hit<OutboundKey>[] {
  // Folding turns "sí" (yes) into "si" (if), a condition word, and "qué" into "que": tell them apart
  // first.
  const marked = text.replace(ACCENTED_YES, 'yes').replace(ACCENTED_WHAT, 'what');
  const folded = foldText(marked);
  if (!folded) return [];
  const lines = text.split(/\r\n?|\n/).map(foldText).join('\n');
  const byLine = foldedByLine(marked, folded);
  const name = foldText(opts.humanName);
  const hits: Hit<OutboundKey>[] = [];
  for (const key of OUTBOUND_ORDER) {
    if (key === 'amount') {
      const match = amountMatch(folded) ?? bareAmountMatch(folded);
      if (match) hits.push({ key, lang: 'any', match });
      continue;
    }
    for (const lang of LANGS) {
      const match = outboundMatch(key, OUTBOUND[lang], folded, lines, byLine, name);
      if (match) {
        hits.push({ key, lang, match });
        break;
      }
    }
  }
  return hits;
}
