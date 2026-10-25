import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  INVENTORY_PAGE_SIZE,
  INVENTORY_SEGMENTS,
  INVENTORY_SORTS,
  RENT_FREQUENCIES,
  SALE_TYPES,
  type InventoryInstallment,
  type InventoryLink,
  type InventoryListingDetail,
  type InventoryOption,
  type InventoryOptions,
  type InventoryPage,
} from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { parseDay } from '../reports/range.js';

const CALL_TIMEOUT_MS = 15_000;
const OPTIONS_TTL_MS = 10 * 60_000;
const OPTION_GROUPS = ['community', 'property_type', 'developer', 'furnishing'] as const;

// Query strings: plain digits only, so "1e400", "-1" and "0x10" never become numbers.
const num = (max: number) =>
  z
    .string()
    .regex(/^\d{1,12}(\.\d{1,4})?$/, 'must be a number')
    .transform(Number)
    .refine((n) => n <= max, `must be at most ${max}`);
const int = (max: number) =>
  z
    .string()
    .regex(/^\d{1,6}$/, 'must be a whole number')
    .transform(Number)
    .refine((n) => n <= max, `must be at most ${max}`);
const text = z
  .string()
  .trim()
  .max(100)
  .transform((v) => v || undefined);
const day = z.string().refine((v) => parseDay(v) !== null, 'must be a real date, YYYY-MM-DD');

// Only these reach the server; anything else in the URL (agency_id, status, limit) is dropped by zod.
const querySchema = z.object({
  segment: z.enum(INVENTORY_SEGMENTS).optional(),
  text: text.optional(),
  community: text.optional(),
  building: text.optional(),
  property_type: text.optional(),
  bedrooms_min: int(50).optional(),
  bedrooms_max: int(50).optional(),
  price_min: num(1e11).optional(),
  price_max: num(1e11).optional(),
  area_min: num(1e7).optional(),
  area_max: num(1e7).optional(),
  furnishing: text.optional(),
  rent_frequency: z.enum(RENT_FREQUENCIES).optional(),
  annual_rent_min: num(1e10).optional(),
  annual_rent_max: num(1e10).optional(),
  sale_type: z.enum(SALE_TYPES).optional(),
  developer: text.optional(),
  project: text.optional(),
  handover_to: day.optional(),
  completion_min: num(100).optional(),
  down_payment_max: num(100).optional(),
  post_handover: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  sort: z.enum(INVENTORY_SORTS).optional(),
  offset: int(100_000).optional(),
});

const str = z.string().nullable().catch(null);
const n = z.number().nullable().catch(null);
// The server's answer, checked and trimmed to what the page shows (no media ids, agency ids or raw portal ids).
const listing = z.object({
  id: z.string(),
  reference_number: str,
  url: z
    .string()
    .nullable()
    .catch(null)
    .transform((u) => (u && /^https?:\/\//i.test(u) ? u : null)),
  title: str,
  property_type: str,
  segment: z.enum(INVENTORY_SEGMENTS).nullable().catch(null),
  bedrooms: n,
  is_studio: z.boolean().nullable().catch(null),
  bathrooms: n,
  area_sqft: n,
  price: n,
  currency: str,
  rent_frequency: str,
  annual_rent: n,
  sale_type: str,
  project_name: str,
  developer_name: str,
  handover_date: str,
  completion_percentage: n,
  down_payment_pct: n,
  pre_handover_pct: n,
  handover_pct: n,
  post_handover_pct: n,
  emirate: str,
  community: str,
  sub_community: str,
  building: str,
  furnishing: str,
  listed_at: str,
});
const httpUrl = z.string().regex(/^https?:\/\//i);
const media = z.object({ kind: z.string(), status: z.string(), url: httpUrl.optional().catch(undefined) });
const link = z.object({ url: httpUrl.nullable().catch(null), title: str });
const installment = z.object({ pct: n, stage: str, description: str });
// get_listing's answer: the summary plus the full facts, trimmed the same way (no ids of other systems, no DLD numbers).
const detail = listing.extend({
  description: str,
  amenities: z.array(z.string()).catch([]),
  latitude: n,
  longitude: n,
  media: z.array(media.nullable().catch(null)).catch([]),
  brochures: z.array(link.nullable().catch(null)).catch([]),
  youtube_videos: z.array(link.nullable().catch(null)).catch([]),
  payment_plans: z.array(z.object({ installments: z.array(installment.nullable().catch(null)).catch([]) }).nullable().catch(null)).catch([]),
  agent: z.object({ name: str, phone: str, mobile: str, whatsapp: str }).nullable().catch(null),
});
const LISTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHOTO_KINDS = new Set(['photo', 'floor_plan']);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** A portal description (HTML) as plain text: line breaks and paragraphs kept, tags dropped, entities decoded. */
export function plainText(html: string | null): string | null {
  if (!html) return null;
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])\s*>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '')
    // Decoded last, so an escaped tag ends up as text, never as markup.
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n\n(?=• )/g, '\n')
    .trim();
  return text || null;
}

function toDetail(d: z.infer<typeof detail>): InventoryListingDetail {
  const { media: m, brochures, youtube_videos, payment_plans, agent, description, ...rest } = d;
  const links = (xs: (z.infer<typeof link> | null)[]): InventoryLink[] =>
    xs.flatMap((x) => (x?.url ? [{ url: x.url, title: x.title }] : []));
  return {
    ...rest,
    description: plainText(description),
    photos: m.flatMap((x) =>
      x && x.status === 'stored' && x.url && PHOTO_KINDS.has(x.kind) ? [{ url: x.url, kind: x.kind as 'photo' | 'floor_plan' }] : [],
    ),
    brochures: links(brochures),
    videos: links(youtube_videos),
    installments: (payment_plans.find((p) => p !== null)?.installments ?? []).filter((i): i is InventoryInstallment => i !== null),
    agent: agent && { name: agent.name, phone: agent.mobile ?? agent.phone, whatsapp: agent.whatsapp },
  };
}

export const searchAnswer = z.object({ total: z.number().int().nonnegative(), items: z.array(listing) });
const summaryAnswer = z.array(z.object({ key: z.unknown(), listings: z.number() }).loose());

/** The connected server's tool, whatever its configured name ({server}__{tool}). */
export function findTool(deps: AppDeps, tool: string): string | null {
  return deps.tools.list().find((t) => t.name.endsWith(`__${tool}`))?.name ?? null;
}

export function failed(req: FastifyRequest, reply: FastifyReply, tool: string, err: unknown): FastifyReply {
  // The detail (a server error, a shape mismatch) is for the admin's log, not for the screen.
  req.log.warn({ tool, error: err instanceof Error ? err.message.slice(0, 300) : String(err) }, 'inventory call failed');
  return sendError(reply, 502, 'inventory_error', 'The inventory server could not answer. Try again.');
}

export async function inventoryRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  let cached: { at: number; options: InventoryOptions } | null = null;

  app.get(
    '/api/inventory',
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply): Promise<InventoryPage | FastifyReply> => {
      const parsed = querySchema.safeParse(req.query);
      if (!parsed.success) {
        return sendError(reply, 400, 'invalid_query', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      }
      const tool = findTool(deps, 'search_listings');
      if (!tool) return sendError(reply, 503, 'inventory_unavailable', 'The inventory server is not connected.');
      const { offset = 0, ...filters } = parsed.data;
      const args = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined));
      let answer;
      try {
        answer = searchAnswer.parse(
          await deps.tools.callJson(tool, { ...args, status: 'active', limit: INVENTORY_PAGE_SIZE, offset }, AbortSignal.timeout(CALL_TIMEOUT_MS)),
        );
      } catch (err) {
        return failed(req, reply, tool, err);
      }
      return { total: answer.total, offset, items: answer.items };
    },
  );

  app.get(
    '/api/inventory/:id',
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply): Promise<InventoryListingDetail | FastifyReply> => {
      const { id } = req.params as { id: string };
      if (!LISTING_ID.test(id)) return sendError(reply, 400, 'invalid_id', 'Not a listing id.');
      const tool = findTool(deps, 'get_listing');
      if (!tool) return sendError(reply, 503, 'inventory_unavailable', 'The inventory server is not connected.');
      let answer;
      try {
        answer = detail.parse(await deps.tools.callJson(tool, { listing_id: id }, AbortSignal.timeout(CALL_TIMEOUT_MS)));
      } catch (err) {
        // The listing went since the list was loaded (or the link is stale).
        if (err instanceof Error && /listing not found$/.test(err.message)) return sendError(reply, 404, 'not_found', 'This listing is no longer in the inventory.');
        return failed(req, reply, tool, err);
      }
      return toDetail(answer);
    },
  );

  app.get(
    '/api/inventory/options',
    { preHandler: requireUser, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply): Promise<InventoryOptions | FastifyReply> => {
      if (cached && Date.now() - cached.at < OPTIONS_TTL_MS) return cached.options;
      const tool = findTool(deps, 'market_summary');
      if (!tool) return { communities: [], property_types: [], developers: [], furnishings: [] };
      let lists: InventoryOption[][];
      try {
        lists = [];
        // One at a time: four parallel group-bys would hold four server connections for a pick list.
        for (const group_by of OPTION_GROUPS) {
          const rows = summaryAnswer.parse(await deps.tools.callJson(tool, { group_by }, AbortSignal.timeout(CALL_TIMEOUT_MS)));
          lists.push(rows.flatMap((r) => (typeof r.key === 'string' && r.key ? [{ value: r.key, listings: r.listings }] : [])));
        }
      } catch (err) {
        return failed(req, reply, tool, err);
      }
      const [communities = [], property_types = [], developers = [], furnishings = []] = lists;
      const options = { communities, property_types, developers, furnishings };
      cached = { at: Date.now(), options };
      return options;
    },
  );
}
