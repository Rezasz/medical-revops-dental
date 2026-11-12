import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { PaymentLink, PMS_TOOLS } from './pms.js';

// An independent copy of the tools FD-9's contract lists, so the registry cannot agree with itself.
const READ_TOOLS = [
  'get_practice',
  'find_patient',
  'get_patient',
  'get_patient_overview',
  'list_patients',
  'list_appointments',
  'list_schedule_blocks',
  'get_availability',
  'list_treatment_plans',
  'list_balances',
  'list_providers',
  'list_operatories',
  'list_waitlist',
  'list_documents',
  'get_document',
  'list_incomplete_notes',
  'check_insurance_participation',
  'list_changes',
  'get_appointments',
  'list_patient_notes',
];

const WRITE_TOOLS = [
  'book_appointment',
  'reschedule_appointment',
  'confirm_appointment',
  'cancel_appointment',
  'add_to_waitlist',
  'remove_from_waitlist',
  'register_new_patient',
  'update_patient',
  'set_contact_preference',
  'add_patient_note',
  'create_records_request',
  'create_payment_link',
];

const entries = (): [string, (typeof PMS_TOOLS)[keyof typeof PMS_TOOLS]][] =>
  Object.entries(PMS_TOOLS) as [string, (typeof PMS_TOOLS)[keyof typeof PMS_TOOLS]][];

describe('the PMS tool contract', () => {
  it('every tool has an input and an output schema and a description, and every write an idempotency key', () => {
    const all = entries();
    expect(all.filter(([, t]) => t.kind === 'read').map(([name]) => name).sort()).toEqual([...READ_TOOLS].sort());
    expect(all.filter(([, t]) => t.kind === 'write').map(([name]) => name).sort()).toEqual([...WRITE_TOOLS].sort());
    for (const [name, tool] of all) {
      expect(tool.input, name).toBeInstanceOf(z.ZodObject);
      expect(tool.output, name).toBeInstanceOf(z.ZodObject); // FD-7 returns structuredContent for plain objects only
      expect(tool.description.trim().length, name).toBeGreaterThanOrEqual(20);
      expect(z.toJSONSchema(tool.input, { io: 'input' }).type, name).toBe('object');
      // the output schema is a real check: an empty object is not a valid answer
      expect(tool.output.safeParse({}).success, name).toBe(false);
      if (tool.kind === 'write') {
        const props = (z.toJSONSchema(tool.input, { io: 'input' }) as { properties: Record<string, { minLength?: number; maxLength?: number }> }).properties;
        expect(props.idempotency_key, name).toMatchObject({ minLength: 8, maxLength: 128 });
      }
    }
  });
});

describe('create_payment_link', () => {
  const link = { url: 'https://pay.example.com/dentrix/pay/abc', expires_at: '2026-11-24T17:00:00.000Z' };

  it('is a write that takes a patient and a key, and answers one link with a url of at most 200 characters and an expiry', () => {
    const tool = PMS_TOOLS.create_payment_link;
    expect(tool.kind).toBe('write');
    expect(tool.input.safeParse({ patient_id: 'p_1', idempotency_key: 'paylink:1:start' }).success).toBe(true);
    // A patient and a key, nothing else: no amount goes in, and an unkeyed write is refused.
    expect(tool.input.safeParse({ patient_id: 'p_1' }).success).toBe(false);
    expect(tool.input.safeParse({ patient_id: 'p_1', idempotency_key: 'paylink:1:start', amount_cents: 100 }).success).toBe(false);
    expect(tool.input.safeParse({ idempotency_key: 'paylink:1:start' }).success).toBe(false);

    expect(tool.output.safeParse({ link }).success).toBe(true);
    expect(PaymentLink.safeParse(link).success).toBe(true);
    expect(PaymentLink.safeParse({ ...link, url: `https://pay.example.com/${'a'.repeat(200 - 'https://pay.example.com/'.length)}` }).success).toBe(true);
    expect(PaymentLink.safeParse({ ...link, url: `https://pay.example.com/${'a'.repeat(201 - 'https://pay.example.com/'.length)}` }).success).toBe(false);
    expect(PaymentLink.safeParse({ ...link, url: 'not a url' }).success).toBe(false);
    expect(PaymentLink.safeParse({ url: link.url }).success).toBe(false);
    expect(PaymentLink.safeParse({ ...link, expires_at: 'tomorrow' }).success).toBe(false);
  });
});

describe('the mock Dentrix against the contract', () => {
  const running: RunningMocks[] = [];
  afterEach(async () => {
    for (const r of running.splice(0)) await r.close();
  });

  it("the mock serves exactly the contract's tools", async () => {
    const m = await startMocks({ modules: [dentrixModule] });
    running.push(m);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/dentrix`), {
        requestInit: { headers: { authorization: `Bearer ${m.token('dentrix')}` } },
      }),
    );
    try {
      const listed = (await client.listTools()).tools.map((t) => t.name).sort();
      const contract = entries()
        .map(([name]) => name)
        .sort();
      expect(listed).toEqual(contract);
      // counted from the independent lists as well as from the registry
      expect(listed).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort());
    } finally {
      await client.close();
    }
  });
});
