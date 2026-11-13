import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PMS_TOOLS } from '../integrations/contracts/pms.js';
import { PROVIDERS } from '../integrations/providers.js';
import { CONNECTOR_ROLES, isConnectorRole, roleTool } from './roles.js';

describe('the connector role registry', () => {
  it('pms is FD-9 PMS_TOOLS, and every tool has a kind and zod schemas', () => {
    expect(CONNECTOR_ROLES.pms.label).toBe('Practice management');
    expect(CONNECTOR_ROLES.pms.tools).toBe(PMS_TOOLS);
    for (const [role, contract] of Object.entries(CONNECTOR_ROLES)) {
      expect(contract.label.trim(), role).not.toBe('');
      for (const [name, tool] of Object.entries(contract.tools)) {
        expect(['read', 'write'], `${role}.${name}`).toContain(tool.kind);
        expect(tool.input, `${role}.${name}`).toBeInstanceOf(z.ZodObject);
        expect(tool.output, `${role}.${name}`).toBeInstanceOf(z.ZodType);
        expect(tool.description.trim(), `${role}.${name}`).not.toBe('');
      }
    }
  });

  it('the mcp provider holds every role, takes a URL, an auth header and a webhook signing secret, and nothing else', () => {
    const mcp = PROVIDERS.mcp;
    expect(mcp).toMatchObject({ kind: 'connector', secrets: ['auth_header', 'webhook_secret'], roles: Object.keys(CONNECTOR_ROLES) });
    expect(mcp?.config.safeParse({ url: 'https://dentrix.example.com/mcp' }).success).toBe(true);
    for (const config of [{}, { url: 'ftp://dentrix.example.com/' }, { url: 'https://u:p@dentrix.example.com/' }, { url: 'https://dentrix.example.com/', token: 'x' }]) {
      expect(mcp?.config.safeParse(config).success, JSON.stringify(config)).toBe(false);
    }
  });

  it('names outside the registry are not roles or tools', () => {
    expect(isConnectorRole('pms')).toBe(true);
    for (const name of ['ads', 'toString', '__proto__', 'constructor', '', 5]) expect(isConnectorRole(name), String(name)).toBe(false);
    expect(roleTool('pms', 'get_practice')).toBe(PMS_TOOLS.get_practice);
    for (const name of ['start_crawl', 'toString', '__proto__', 'constructor']) expect(roleTool('pms', name), name).toBeUndefined();
  });
});
