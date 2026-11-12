// Dentrix Pay (demo) (FD-50): the payment link a reminder carries, and the public page behind it. The link is a
// capability: whoever holds the URL may see the balance and pay it, so the id is 128 random bits from the system's
// generator (never the mocks' seeded one, whose links could be guessed), every answer is kept out of caches and
// referrers, and nothing here names the patient or logs the id.

import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Balance, Practice } from '../../integrations/contracts/pms.js';
import { nowIso, nowMs } from '../../lib/clock.js';
import type { MockContext } from '../app.js';
import { requirePatient } from './read.js';

/** The store kind of a link. Not one of the contract's change kinds, so `list_changes` never lists it. */
const KIND = 'pay_link';
const LINK_DAYS = 14;
const PAGE_PATH = '/dentrix/pay';
const EXPIRED = 'This link has expired. Please call the office.';

interface PayLink {
  id: string;
  patient_id: string;
  created_at: string;
  expires_at: string;
  paid_at: string | null;
}

/** A link for a patient the ledger knows; an unknown patient is `not_found`. The caller's transaction covers the write. */
export function createPaymentLink(ctx: MockContext, patientId: string): { url: string; expires_at: string } {
  requirePatient(ctx, patientId);
  const created = nowMs();
  const link: PayLink = {
    id: randomBytes(16).toString('base64url'),
    patient_id: patientId,
    created_at: new Date(created).toISOString(),
    expires_at: new Date(created + LINK_DAYS * 86_400_000).toISOString(),
    paid_at: null,
  };
  ctx.store.put(KIND, link.id, link);
  return { url: `${ctx.env.MOCKS_PUBLIC_URL}${PAGE_PATH}/${link.id}`, expires_at: link.expires_at };
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c] as string);

const dollars = (cents: number): string => `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:2rem auto;padding:0 1rem;color:#1b2430}
.banner{background:#fff4d6;border:1px solid #e0c36a;padding:.5rem .75rem;border-radius:.4rem;font-size:.9rem}
button{font:inherit;padding:.6rem 1.2rem;border:0;border-radius:.4rem;background:#1f6f5c;color:#fff;cursor:pointer}</style>
</head>
<body>
${body}
</body>
</html>
`;
}

const BANNER = '<p class="banner">Demo — no real payment</p>';

/** A link that can be used now: known, not paid and not past its expiry (at the instant, not after). */
function usable(ctx: MockContext, id: string): PayLink | null {
  const link = ctx.store.get<PayLink>(KIND, id);
  if (!link || link.paid_at !== null || Date.parse(link.expires_at) <= nowMs()) return null;
  return link;
}

function send(reply: FastifyReply, status: number, html: string): FastifyReply {
  return reply.code(status).type('text/html; charset=utf-8').send(html);
}

const gone = (reply: FastifyReply): FastifyReply => send(reply, 404, page('Link expired', `${BANNER}\n<p>${EXPIRED}</p>`));

/** GET and POST /dentrix/pay/:id, public: the link is the capability. */
export function registerPayPages(app: FastifyInstance, ctx: MockContext): void {
  void app.register(async (pay) => {
    // A form with no fields still posts as urlencoded; there is nothing in it to read.
    pay.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, _body, done) => done(null, undefined));

    pay.addHook('onRequest', async (req, reply) => {
      reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
      // The mocks' request line logs the path, and here the path is the secret: the route has matched already, so the
      // line gets the route's own shape instead.
      req.raw.url = `${PAGE_PATH}/:id`;
    });

    pay.get<{ Params: { id: string } }>(`${PAGE_PATH}/:id`, async (req, reply) => {
      const link = usable(ctx, req.params.id);
      if (!link) return gone(reply);
      const practice = ctx.store.get<Practice>('practice', 'practice')?.name ?? 'the practice';
      const due = ctx.store.get<Balance>('balance', link.patient_id)?.total_cents ?? 0;
      return send(
        reply,
        200,
        page(
          'Pay your balance',
          `${BANNER}
<h1>${escapeHtml(practice)}</h1>
<p>Balance due: ${dollars(due)}</p>
<form method="post" action="${PAGE_PATH}/${escapeHtml(link.id)}"><button type="submit">Pay now (demo)</button></form>`,
        ),
      );
    });

    pay.post<{ Params: { id: string } }>(`${PAGE_PATH}/:id`, async (req, reply) => {
      const paid = ctx.store.transaction(() => {
        const link = usable(ctx, req.params.id);
        if (!link) return false;
        const balance = ctx.store.get<Balance>('balance', link.patient_id);
        // The put writes the change log: the app's incremental sync reads the zero from there.
        if (balance) {
          ctx.store.put<Balance>('balance', link.patient_id, {
            ...balance,
            as_of: ctx.today(),
            total_cents: 0,
            aging: { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 },
          });
        }
        ctx.store.put<PayLink>(KIND, link.id, { ...link, paid_at: nowIso() });
        return true;
      });
      if (!paid) return gone(reply);
      return send(reply, 200, page('Paid', `${BANNER}\n<h1>Paid (demo)</h1>\n<p>Thank you. No real payment was made.</p>`));
    });
  });
}
