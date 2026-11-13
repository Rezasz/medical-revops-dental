import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { EmailSendRequest, SmsSendRequest } from '../../integrations/contracts/mockProvider.js';
import { LocalDate, type Appointment, type IncompleteNote, type Patient, type PatientDocument, type Practice, type Provider, type ScheduleBlock } from '../../integrations/contracts/pms.js';
import { now } from '../../lib/clock.js';
import type { MockContext, MockModule } from '../app.js';
import { PHOTO_CONSENT_TITLE } from '../dentrix/generate.js';
import { fold } from '../dentrix/insurance.js';
import { signIncompleteNote } from '../dentrix/write.js';
import { bearerGuard, MockToolError } from '../mcp.js';
import { listMockMessages, simulateInboundEmail, simulateInboundSms } from '../messaging/module.js';
import { bookDay } from './book.js';
import { BOOK_PAGE } from './bookPage.js';
import { SIM_PAGE } from './page.js';
import { registerSimVoice } from './voiceRoutes.js';
import { registerSimReviews } from './reviewsRoutes.js';
import { registerSimSocial } from './socialRoutes.js';
import { registerSimAds } from './adsRoutes.js';

// The two pages the demo is driven from (spec 6.2): the patient simulator and the Dentrix appointment book. The pages
// carry no secret; every call they make to /sim/api needs the simulator token, which the person types once.
// Patient names and message text appear on these pages (all fictional) and never in a log line or an error body.

const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";
const MAX_PATIENTS = 20;
const MAX_THREAD = 200;

// Whitespace alone is not a message. The send schemas (FD-13) stay as they are; the check is a refinement, so the text a
// patient typed is queued exactly as typed.
const notBlank = (value: string): boolean => value.trim() !== '';
const SmsFromPatient = SmsSendRequest.pick({ from: true, body: true }).extend({ body: SmsSendRequest.shape.body.refine(notBlank) });
const EmailFromPatient = EmailSendRequest.pick({ from: true, subject: true, text: true, in_reply_to: true }).extend({
  text: EmailSendRequest.shape.text.refine(notBlank),
});
const BookQuery = z.object({ date: LocalDate.optional() });
const ThreadQuery = z.object({ channel: z.enum(['sms', 'email']), party: z.string().min(1).max(320) });

/** 400 with the names of the fields that failed, never their values (the shape the providers' own API uses). */
function refuse(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const fields = [...new Set(error.issues.map((i) => (i.path.length ? i.path.join('.') : '$')))];
  return reply.code(400).send({ error: 'invalid_request', fields });
}

function practiceOf(ctx: MockContext): Practice {
  const practice = ctx.store.get<Practice>('practice', 'practice');
  if (!practice) throw new MockToolError('unavailable', 'the practice has not been seeded');
  return practice;
}

const digits = (text: string): string => text.replace(/\D/g, '');

/** A patient matches when the name (accents and case ignored), the phone (digits only once there are three) or the email contains `q`. */
function matchesQuery(p: Patient, q: string): boolean {
  if (q === '') return true;
  const needle = fold(q);
  const wanted = digits(q);
  return (
    fold(`${p.first_name} ${p.last_name}`).includes(needle) ||
    (p.email !== null && fold(p.email).includes(needle)) ||
    (p.phone !== null && (p.phone.includes(q) || (wanted.length >= 3 && digits(p.phone).includes(wanted))))
  );
}

function sendPage(reply: FastifyReply, html: string): FastifyReply {
  return reply
    .header('content-security-policy', CONTENT_SECURITY_POLICY)
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .type('text/html; charset=utf-8')
    .send(html);
}

export const simModule: MockModule = {
  name: 'sim',
  secrets: ['MOCKS_SIMULATOR_TOKEN'],
  register(app, ctx) {
    app.get('/sim', async (_req, reply) => sendPage(reply, SIM_PAGE));
    app.get('/sim/book', async (_req, reply) => sendPage(reply, BOOK_PAGE));
    registerSimVoice(app, ctx);
    registerSimReviews(app, ctx);
    registerSimSocial(app, ctx);
    registerSimAds(app, ctx);

    // The token check is an onRequest hook of this scope, so it covers /sim/api only and runs before a body is parsed.
    void app.register(
      async (api) => {
        api.addHook('onRequest', bearerGuard(ctx.secret('MOCKS_SIMULATOR_TOKEN')));

        api.get('/patients', async (req) => {
          const raw = (req.query as { q?: unknown }).q;
          const q = typeof raw === 'string' ? raw.trim().slice(0, 100) : '';
          const byName = (a: Patient, b: Patient): number =>
            a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name) || a.id.localeCompare(b.id);
          const patients = ctx.store
            .list<Patient>('patient')
            .filter((p) => matchesQuery(p, q))
            .sort(byName)
            .slice(0, MAX_PATIENTS)
            .map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}`, phone: p.phone, email: p.email }));
          return { patients };
        });

        api.get('/practice', async () => {
          const practice = practiceOf(ctx);
          return { name: practice.name, sms_number: practice.phone, email: practice.email, time_zone: ctx.env.MOCKS_TIME_ZONE };
        });

        api.post('/sms', async (req, reply) => {
          const parsed = SmsFromPatient.safeParse(req.body);
          if (!parsed.success) return refuse(reply, parsed.error);
          return simulateInboundSms(ctx, { ...parsed.data, to: practiceOf(ctx).phone });
        });

        api.post('/email', async (req, reply) => {
          const parsed = EmailFromPatient.safeParse(req.body);
          if (!parsed.success) return refuse(reply, parsed.error);
          return simulateInboundEmail(ctx, { ...parsed.data, to: practiceOf(ctx).email });
        });

        api.get('/thread', async (req, reply) => {
          const parsed = ThreadQuery.safeParse(req.query);
          if (!parsed.success) return refuse(reply, parsed.error);
          // Newest first from the provider; the page reads oldest first and shows the last 200.
          const messages = listMockMessages(ctx, parsed.data).slice(0, MAX_THREAD).reverse();
          return { messages };
        });

        api.get('/book', async (req, reply) => {
          const parsed = BookQuery.safeParse(req.query);
          if (!parsed.success) return refuse(reply, parsed.error);
          const { store } = ctx;
          return bookDay(
            {
              blocks: store.list<ScheduleBlock>('block'),
              appointments: store.list<Appointment>('appointment'),
              patients: store.list<Patient>('patient'),
              providers: store.list<Provider>('provider'),
              notes: store.list<IncompleteNote>('incomplete_note'),
            },
            parsed.data.date ?? ctx.today(),
            now(),
            ctx.env.MOCKS_TIME_ZONE,
          );
        });

        api.post('/notes/:id/sign', async (req, reply) => {
          const { id } = req.params as { id: string };
          try {
            signIncompleteNote(ctx, id);
          } catch (err) {
            if (err instanceof MockToolError && err.code === 'not_found') return reply.code(404).send({ error: 'not_found' });
            throw err;
          }
          return reply.code(204).send();
        });

        // Sign photo consent (FD-75): the patient signs the practice's photo and marketing consent today, as the form at
        // the desk would. It adds the consent document the app's consent check reads through list_documents.
        api.post('/patients/:id/photo-consent', async (req, reply) => {
          const { id } = req.params as { id: string };
          if (!ctx.store.get<Patient>('patient', id)) return reply.code(404).send({ error: 'not_found' });
          ctx.store.transaction(() => {
            const taken = ctx.store
              .list<PatientDocument>('document')
              .map((d) => /^doc_pc_(\d+)$/.exec(d.id)?.[1])
              .filter((n): n is string => n !== undefined)
              .map(Number);
            const docId = `doc_pc_${String(Math.max(0, ...taken) + 1).padStart(3, '0')}`;
            ctx.store.put<PatientDocument>('document', docId, { id: docId, patient_id: id, kind: 'consent', title: PHOTO_CONSENT_TITLE, created_on: ctx.today() });
          });
          return reply.code(204).send();
        });
      },
      { prefix: '/sim/api' },
    );
  },
};
