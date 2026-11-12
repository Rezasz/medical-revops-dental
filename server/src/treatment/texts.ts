// The words the treatment follow-up says to a patient (FD-49): fixed, in the two languages the practice answers in. The
// action hands the text to the runner as the answer's `say`, so it is sent verbatim through the send gate. No
// treatment, provider, amount or diagnosis; both pass the outbound checks (texts.test.ts).

export const FEAR_TEXT: Record<'en' | 'es', string> = {
  en: "Many people feel nervous about dental work, and that's okay. We'll go at your pace, and you can ask the doctor anything before you decide.",
  es: 'Mucha gente se siente nerviosa ante el trabajo dental, y eso está bien. Iremos a su ritmo, y puede preguntarle al doctor lo que quiera antes de decidir.',
};
