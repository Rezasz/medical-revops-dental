// Each MCP connector's tools as its server last listed them (FD-83, spec §6.2): which ones the role contract names,
// whether each fits the contract's inputs, and whether the app may call it. Sync rewrites the connector's rows in one
// transaction: a contract tool keeps its earlier choice (allowed when new), and a tool outside the contract is stored
// blocked for good, since the app has no code that calls it. A contract tool the listing leaves out keeps its row,
// unlisted, so an admin's block survives a server that drops the tool for a while, or lists nothing. A connector with
// no rows was never synced: its role client then allows every contract tool (allowedTools answers null).

import { checkContract, checkSummary, type ContractCheck } from '../connectors/check.js';
import { isConnectorRole, roleContract, roleTool, type ConnectorRole } from '../connectors/roles.js';
import type { IntegrationCategory, IntegrationView, ToolRow, ToolsView } from '../contracts.js';
import { tx, type Db } from '../db/core.js';
import { CONNECTOR_CATEGORY } from './catalog.js';
import { getIntegration, IntegrationNotFoundError } from './store.js';

/** A server that lists more tools than this is refused, with nothing written. */
export const MAX_TOOLS = 200;

/** Errors name no tool and no value: a tool name comes from the connector's server. */
export class NotAConnectorError extends Error {
  override name = 'NotAConnectorError';
}
export class UnknownToolError extends Error {
  override name = 'UnknownToolError';
}
export class NotInContractError extends Error {
  override name = 'NotInContractError';
}
export class TooManyToolsError extends Error {
  override name = 'TooManyToolsError';
}

interface StoredTool {
  tool: string;
  in_contract: number;
  schema_ok: number;
  allowed: number;
  listed: number;
  synced_at: string;
}

/** The category an integration's row sits in on the screen: by kind, and a connector by its role. */
export function categoryOf(v: IntegrationView): IntegrationCategory {
  if (v.kind === 'llm') return 'ai';
  if (v.kind === 'channel') return 'channels';
  // The store only lets a connector hold a registered role; a row from before a role was removed shows as practice.
  return isConnectorRole(v.role) ? CONNECTOR_CATEGORY[v.role] : 'practice';
}

/** The role of an `mcp` connector; the store's error when there is no such integration, else NotAConnectorError. */
function connectorRole(db: Db, id: number): ConnectorRole {
  const view = getIntegration(db, id);
  if (!view) throw new IntegrationNotFoundError('integration not found');
  if (view.kind !== 'connector' || view.provider !== 'mcp' || !isConnectorRole(view.role)) {
    throw new NotAConnectorError('integration is not an MCP connector');
  }
  return view.role;
}

function storedTools(db: Db, id: number): StoredTool[] {
  return db
    .prepare('SELECT tool, in_contract, schema_ok, allowed, listed, synced_at FROM integration_tools WHERE integration_id = ? ORDER BY in_contract DESC, tool')
    .all(id) as StoredTool[];
}

/** The contract check with the blocked contract tools counted as unavailable too. */
export function withBlocked(check: ContractCheck, blocked: readonly string[]): ToolsView['check'] {
  const shown = blocked.filter((t) => !check.missing.includes(t));
  const out = new Set([...check.missing, ...check.mismatched, ...shown]);
  return { ...check, available: check.total - out.size, blocked: shown };
}

/** "10 of 11 actions available; blocked: <tool>": checkSummary's names and counts, with the blocked tools. */
export function toolsSummary(check: ToolsView['check']): string {
  const parts = [checkSummary(check)];
  if (check.blocked.length > 0) parts.push(`blocked: ${check.blocked.join(', ')}`);
  return parts.join('; ');
}

/** The contract tools a role client would refuse under `allowed`, in contract order; none when never synced. */
export function blockedTools(role: ConnectorRole, allowed: ReadonlySet<string> | null): string[] {
  if (allowed === null) return [];
  return Object.keys(roleContract(role).tools).filter((t) => !allowed.has(t));
}

function viewOf(db: Db, id: number, role: ConnectorRole): ToolsView {
  const stored = storedTools(db, id);
  const byName = new Map(stored.map((r) => [r.tool, r]));
  const contract = Object.keys(roleContract(role).tools);
  // An unlisted row is missing, never available: the server did not offer the tool at the last sync.
  const missing = contract.filter((t) => byName.get(t)?.listed !== 1);
  const mismatched = contract.filter((t) => byName.get(t)?.listed === 1 && byName.get(t)?.schema_ok === 0);
  const blocked = contract.filter((t) => byName.get(t)?.allowed === 0);
  const check = withBlocked({ available: 0, total: contract.length, missing, mismatched }, blocked);
  const rows: ToolRow[] = stored.map((r) => ({
    tool: r.tool,
    in_contract: r.in_contract === 1,
    schema_ok: r.schema_ok === 1,
    allowed: r.allowed === 1,
    required: roleTool(role, r.tool) !== undefined,
    listed: r.listed === 1,
    synced_at: r.synced_at,
  }));
  return { rows, check, summary: stored.length === 0 ? 'Not synced yet' : toolsSummary(check) };
}

/** The connector's tools as last synced. */
export function getTools(db: Db, id: number): ToolsView {
  return viewOf(db, id, connectorRole(db, id));
}

/**
 * Rewrites the connector's rows from what its server listed, in one transaction. A name listed twice counts once. A
 * stored contract tool left out keeps its row with listed = 0 and its other values; any other row left out goes.
 * TooManyToolsError, with nothing written, past MAX_TOOLS.
 */
export function syncTools(db: Db, id: number, server: readonly { name: string; inputSchema: unknown }[], now: Date): ToolsView {
  const listed = [...new Map(server.map((t) => [t.name, t] as const)).values()];
  if (listed.length > MAX_TOOLS) throw new TooManyToolsError('the server lists too many tools');
  const at = now.toISOString();
  return tx(db, () => {
    const role = connectorRole(db, id);
    const { mismatched } = checkContract(role, listed);
    const stored = storedTools(db, id);
    const earlier = new Map(stored.map((r) => [r.tool, r.allowed === 1]));
    const names = new Set(listed.map((t) => t.name));
    const unlist = db.prepare('UPDATE integration_tools SET listed = 0 WHERE integration_id = ? AND tool = ?');
    const drop = db.prepare('DELETE FROM integration_tools WHERE integration_id = ? AND tool = ?');
    for (const r of stored) {
      if (names.has(r.tool)) drop.run(id, r.tool);
      else if (roleTool(role, r.tool) !== undefined) unlist.run(id, r.tool);
      else drop.run(id, r.tool);
    }
    const insert = db.prepare(
      'INSERT INTO integration_tools (integration_id, tool, in_contract, schema_ok, allowed, listed, synced_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
    );
    for (const { name } of listed) {
      const inContract = roleTool(role, name) !== undefined;
      const allowed = inContract && (earlier.get(name) ?? true);
      insert.run(id, name, inContract ? 1 : 0, mismatched.includes(name) ? 0 : 1, allowed ? 1 : 0, at);
    }
    return viewOf(db, id, role);
  });
}

/** Turns a synced contract tool on or off. UnknownToolError when it was not listed; NotInContractError outside the contract. */
export function setToolAllowed(db: Db, id: number, tool: string, allowed: boolean): ToolsView {
  return tx(db, () => {
    const role = connectorRole(db, id);
    const row = db.prepare('SELECT in_contract FROM integration_tools WHERE integration_id = ? AND tool = ?').get(id, tool) as
      | { in_contract: number }
      | undefined;
    if (!row) throw new UnknownToolError('the connector did not list that tool');
    if (row.in_contract !== 1 || roleTool(role, tool) === undefined) throw new NotInContractError('the tool is not in the role contract');
    db.prepare('UPDATE integration_tools SET allowed = ? WHERE integration_id = ? AND tool = ?').run(allowed ? 1 : 0, id, tool);
    return viewOf(db, id, role);
  });
}

/** The tools the connector's client may call; null when it was never synced (every contract tool is then allowed). */
export function allowedTools(db: Db, id: number): ReadonlySet<string> | null {
  const stored = db.prepare('SELECT tool, allowed FROM integration_tools WHERE integration_id = ?').all(id) as { tool: string; allowed: number }[];
  if (stored.length === 0) return null;
  return new Set(stored.filter((r) => r.allowed === 1).map((r) => r.tool));
}

// One Test or Sync at a time per integration: both reach the connector's server, and a second would only race the first.
const inFlight = new WeakMap<Db, Set<number>>();

/** Claims the integration for one Test or Sync; the release function, or null while another holds it. */
export function claimIntegration(db: Db, id: number): (() => void) | null {
  let held = inFlight.get(db);
  if (!held) inFlight.set(db, (held = new Set()));
  if (held.has(id)) return null;
  held.add(id);
  const mine = held;
  return () => void mine.delete(id);
}
