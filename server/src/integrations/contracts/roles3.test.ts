import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { eligibilityModule } from '../../mocks/eligibility/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { payerModule } from '../../mocks/payer/module.js';
import { referralModule } from '../../mocks/referral/module.js';
import { ELIGIBILITY_TOOLS } from './eligibility.js';
import { PAYER_PORTAL_TOOLS } from './payerPortal.js';
import { REFERRAL_TOOLS } from './referral.js';

type Anyone = { kind: 'read' | 'write'; input: z.ZodType; output: z.ZodType; description: string };

// An independent copy of the tool names the plan lists, so a registry cannot agree with itself.
const ROLES = [
  {
    role: 'eligibility',
    path: '/mcp/eligibility',
    module: eligibilityModule,
    tools: ELIGIBILITY_TOOLS as Record<string, Anyone>,
    names: ['check_eligibility', 'list_supported_payers'],
  },
  {
    role: 'payer_portal',
    path: '/mcp/payer-portal',
    module: payerModule,
    tools: PAYER_PORTAL_TOOLS as Record<string, Anyone>,
    names: ['get_authorization_requirements', 'get_authorization_status', 'get_va_authorization', 'submit_authorization', 'submit_va_treatment_record'],
  },
  {
    role: 'referral_network',
    path: '/mcp/referral-network',
    module: referralModule,
    tools: REFERRAL_TOOLS as Record<string, Anyone>,
    names: ['get_referral_status', 'search_specialists', 'send_referral'],
  },
] as const;

describe('the eligibility, payer-portal and referral contracts', () => {
  it('every tool of the three contracts has an input, an output and a description', () => {
    for (const { role, tools, names } of ROLES) {
      expect(Object.keys(tools).sort(), role).toEqual([...names]);
      for (const [name, tool] of Object.entries(tools)) {
        const label = `${role}.${name}`;
        expect(['read', 'write'], label).toContain(tool.kind);
        expect(tool.input, label).toBeInstanceOf(z.ZodObject);
        expect(tool.output, label).toBeInstanceOf(z.ZodObject); // FD-7 returns structuredContent for plain objects only
        expect(tool.description.trim().length, label).toBeGreaterThanOrEqual(20);
        expect(z.toJSONSchema(tool.input, { io: 'input' }).type, label).toBe('object');
        // the output schema is a real check: an empty object is not a valid answer
        expect(tool.output.safeParse({}).success, label).toBe(false);
      }
    }
  });
});

describe('the three mocks against their contracts', () => {
  const running: RunningMocks[] = [];
  afterEach(async () => {
    for (const r of running.splice(0)) await r.close();
  });

  it("each mock serves exactly its contract's tools", async () => {
    const m = await startMocks({ modules: [dentrixModule, ...ROLES.map((r) => r.module)] });
    running.push(m);
    for (const { role, path, tools } of ROLES) {
      const client = new Client({ name: 'test', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${m.url}${path}`), {
          requestInit: { headers: { authorization: `Bearer ${m.token(role)}` } },
        }),
      );
      try {
        const listed = (await client.listTools()).tools.map((t) => t.name).sort();
        expect(listed, role).toEqual(Object.keys(tools).sort());
        expect(listed.length, role).toBeGreaterThan(0);
      } finally {
        await client.close();
      }
    }
  });
});
