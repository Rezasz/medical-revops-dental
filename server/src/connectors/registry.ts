// The connector registry (spec §6.2): the app asks it for a role's client. One enabled connector holds each role (the
// integrations store's index); its client is built on first ask and dropped on reload(), which the integrations
// routes call after any change to a connector. Also the `mcp` provider's tester: the contract check.

import { pino } from 'pino';
import type { ConnectorStatus } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { Logger } from '../deps.js';
import type { Env } from '../env.js';
import { getIntegration, listIntegrations, readSecret, type IntegrationView } from '../integrations/store.js';
import type { IntegrationTester } from '../integrations/testing.js';
import { allowedTools, blockedTools, toolsSummary, withBlocked } from '../integrations/tools.js';
import { checkContract } from './check.js';
import { CLIENT_LIMITS, ConnectorCallError, createRoleClient, type ClientLimits, type ClosableRoleClient, type RoleClient } from './client.js';
import { CONNECTOR_ROLES, isConnectorRole, type ConnectorRole } from './roles.js';
import { createSafeFetch, hostPortOf, MAX_RESPONSE_BYTES, REQUEST_TIMEOUT_MS, type FetchLike } from './safeFetch.js';

export interface ConnectorRegistry {
  /** null: no enabled connector holds the role */
  forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null;
  /** one row per role in CONNECTOR_ROLES */
  status(): ConnectorStatus[];
  /** drop the clients; the next forRole reads the store */
  reload(): void;
  close(): Promise<void>;
}

export interface ConnectorLimits extends ClientLimits {
  /** a Test's connect and tools/list together */
  testMs: number;
}

export const CONNECTOR_LIMITS: ConnectorLimits = {
  ...CLIENT_LIMITS,
  // Under the runner's 15 s (TEST_TIMEOUT_MS): a Test that runs out reports timeout rather than being cut off.
  testMs: 12_000,
};

/** The allowlist: CONNECTOR_HOST_ALLOWLIST, plus MOCKS_URL's host:port when the mocks are seeded (operator-set env). */
export function connectorAllowHosts(env: Env): string[] {
  const hosts = [...env.CONNECTOR_HOST_ALLOWLIST];
  if (env.SEED_CONNECTORS === 'mocks' && env.MOCKS_URL) hosts.push(hostPortOf(new URL(env.MOCKS_URL)));
  return hosts;
}

function safeFetchFor(env: Env | null): FetchLike {
  return createSafeFetch({ allowHosts: env ? connectorAllowHosts(env) : [], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: REQUEST_TIMEOUT_MS });
}

// The tester has no deps of its own (its signature is the integrations store's), so it uses the fetch, log and store of
// the registry the app built; with none, the safe fetch with no allowlist, no log and no store.
let testerContext: { fetch: FetchLike; log: Logger; limits: ConnectorLimits; db: Db | null } | null = null;

const contextOrDefault = () => testerContext ?? { fetch: safeFetchFor(null), log: pino({ level: 'silent' }), limits: CONNECTOR_LIMITS, db: null };

const errorClassOf = (err: unknown): string => (err instanceof ConnectorCallError && ['blocked', 'timeout'].includes(err.code) ? err.code : 'unavailable');

/**
 * An `mcp` connector's server tools, listed over a client of its own (so a connector not yet enabled can be listed),
 * within the Test's time (testMs). ConnectorCallError with its code when the listing fails; unavailable when the row
 * is not a connector with a URL.
 */
export async function listConnectorTools(
  view: IntegrationView,
  secret: (name: string) => string | null,
  signal: AbortSignal,
): Promise<{ name: string; inputSchema: unknown }[]> {
  const role = view.role;
  const url = view.config.url;
  if (!isConnectorRole(role) || typeof url !== 'string') throw new ConnectorCallError('unavailable');
  const { fetch, log, limits } = contextOrDefault();
  const client = createRoleClient({ role, url, authHeader: secret('auth_header'), fetch, log, limits });
  try {
    return await client.listServerTools(AbortSignal.any([signal, AbortSignal.timeout(limits.testMs)]));
  } finally {
    await client.close();
  }
}

/**
 * The `mcp` provider's Test: connects, lists the server's tools and checks them against the role's contract, counting a
 * contract tool the connector's client would refuse (blocked on the Integrations screen) as unavailable. ok only when
 * nothing is missing, mismatched or blocked; the summary is names and counts, and a failure's class is
 * contract_incomplete, blocked, timeout or unavailable.
 */
export const mcpContractTester: IntegrationTester = async (view, secret, signal) => {
  const role = view.role;
  if (!isConnectorRole(role)) return { ok: false, errorClass: 'unavailable' };
  try {
    const listed = await listConnectorTools(view, secret, signal);
    const { db } = contextOrDefault();
    const check = withBlocked(checkContract(role, listed), blockedTools(role, db ? allowedTools(db, view.id) : null));
    const summary = toolsSummary(check);
    const complete = check.missing.length === 0 && check.mismatched.length === 0 && check.blocked.length === 0;
    return complete ? { ok: true, summary } : { ok: false, errorClass: 'contract_incomplete', summary };
  } catch (err) {
    // A failed listing only; anything else (a saved key that does not open) reaches the runner, which names its class.
    if (!(err instanceof ConnectorCallError)) throw err;
    return { ok: false, errorClass: errorClassOf(err) };
  }
};

type Clients = { [R in ConnectorRole]?: ClosableRoleClient<R> };

export function createConnectorRegistry(
  deps: { db: Db; env: Env; settingsKey: Buffer; log: Logger },
  opts: { fetch?: FetchLike; limits?: Partial<ConnectorLimits> } = {},
): ConnectorRegistry {
  const { db, log } = deps;
  const fetch = opts.fetch ?? safeFetchFor(deps.env);
  const limits: ConnectorLimits = { ...CONNECTOR_LIMITS, ...opts.limits };
  const context = { fetch, log, limits, db };
  testerContext = context;
  let clients: Clients = {};
  let closed = false;

  function build<R extends ConnectorRole>(role: R): ClosableRoleClient<R> | null {
    const id = db
      .prepare("SELECT id FROM integrations WHERE kind = 'connector' AND role = ? AND enabled = 1 ORDER BY id LIMIT 1")
      .pluck()
      .get(role) as number | undefined;
    const view = id === undefined ? null : getIntegration(db, id);
    if (!view || view.provider !== 'mcp' || typeof view.config.url !== 'string') return null;
    let authHeader: string | null = null;
    try {
      authHeader = readSecret(db, deps.settingsKey, view.id, 'auth_header');
    } catch (err) {
      // A sealed value that does not open (another SETTINGS_KEY): the client goes without, and the server refuses it.
      log.warn({ role, integration_id: view.id, err_class: err instanceof Error ? err.constructor.name : typeof err }, 'connector secret unreadable');
    }
    // Read at build: reload() after a Sync or a toggle drops this client, and the next forRole reads the store again.
    return createRoleClient({ role, url: view.config.url, authHeader, fetch, log, limits, allowed: allowedTools(db, view.id) });
  }

  function closeAll(): Promise<void>[] {
    const all = Object.values(clients);
    clients = {};
    return all.map((c) => c.close());
  }

  return {
    forRole(role) {
      if (closed) return null;
      const cached = clients[role];
      if (cached) return cached;
      const built = build(role);
      // One key per role, each holding that role's client: the compiler cannot follow the correlation once there are several roles.
      if (built) (clients as Record<ConnectorRole, ClosableRoleClient<ConnectorRole> | undefined>)[role] = built;
      return built;
    },

    status() {
      const connectors = listIntegrations(db).filter((i) => i.kind === 'connector');
      return (Object.keys(CONNECTOR_ROLES) as ConnectorRole[]).map((role): ConnectorStatus => {
        const mine = connectors.filter((c) => c.role === role).sort((a, b) => b.id - a.id);
        const shown = mine.find((c) => c.enabled) ?? mine[0];
        const label = CONNECTOR_ROLES[role].label;
        if (!shown) {
          return { role, label, integration_id: null, name: null, state: 'missing', last_tested_at: null, last_error_class: null, last_test_summary: null };
        }
        return {
          role,
          label,
          integration_id: shown.id,
          name: shown.name,
          state: shown.enabled ? shown.status : 'disabled',
          last_tested_at: shown.last_tested_at,
          last_error_class: shown.last_error_class,
          last_test_summary: shown.last_test_summary,
        };
      });
    },

    reload() {
      for (const closing of closeAll()) void closing.catch(() => {});
    },

    async close() {
      closed = true;
      await Promise.all(closeAll());
      if (testerContext === context) testerContext = null;
    },
  };
}
