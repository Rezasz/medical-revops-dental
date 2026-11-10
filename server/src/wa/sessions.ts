import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import type { WaInbound, WaOwner, WaSessions, WaSessionStatus, WaSessionView } from '../contracts.js';
import { nowIso } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { BUSINESS_AUTH_DIR, type SocketEvent, type SocketFactory, type WaSocket } from './socket.js';

export interface WaSessionsOpts {
  socketFactory: SocketFactory;
  /** Every message of the business socket; the inbound pipeline. */
  onBusinessMessage(msg: WaInbound): Promise<void>;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

interface Entry {
  owner: WaOwner;
  status: WaSessionStatus;
  qr: string | null;
  linked: string | null;
  socket: WaSocket | null;
  /** true between the socket's 'open' and 'close' events: only then can it send */
  open: boolean;
  /** bumped whenever the socket is replaced or dropped, so events of a stale socket are ignored */
  generation: number;
  attempts: number;
  timer: NodeJS.Timeout | null;
  starting: Promise<void> | null;
}

interface SessionRow {
  owner: string;
  status: WaSessionStatus;
  linked_number: string | null;
}

export interface SessionManager extends WaSessions {
  /** The business socket if it is connected; the only socket the sender may use. */
  businessSocket(): WaSocket | null;
}

export function createWaSessions(deps: AppDeps, opts: WaSessionsOpts): SessionManager {
  const baseMs = opts.reconnectBaseMs ?? 2_000;
  const maxMs = opts.reconnectMaxMs ?? 60_000;
  const authRoot = join(deps.env.DATA_DIR, 'wa-auth');
  const entries = new Map<WaOwner, Entry>();

  const authDir = (_owner: WaOwner): string => join(authRoot, BUSINESS_AUTH_DIR);
  const wipeAuth = (owner: WaOwner): void => rmSync(authDir(owner), { recursive: true, force: true });

  function readRow(owner: WaOwner): SessionRow | null {
    return (deps.db.prepare('SELECT owner, status, linked_number FROM wa_sessions WHERE owner = ?').get(owner) as SessionRow | undefined) ?? null;
  }

  function saveRow(e: Entry): void {
    deps.db
      .prepare(
        `INSERT INTO wa_sessions (owner, status, linked_number, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (owner) DO UPDATE SET status = excluded.status, linked_number = excluded.linked_number,
           updated_at = excluded.updated_at`,
      )
      .run(e.owner, e.status, e.linked, nowIso());
  }

  function entryFor(owner: WaOwner): Entry {
    let e = entries.get(owner);
    if (!e) {
      const row = readRow(owner);
      e = { owner, status: row?.status ?? 'unlinked', qr: null, linked: row?.linked_number ?? null, socket: null, open: false, generation: 0, attempts: 0, timer: null, starting: null };
      entries.set(owner, e);
    }
    return e;
  }

  function toView(owner: WaOwner): WaSessionView {
    const e = entries.get(owner);
    if (e) {
      return {
        owner,
        status: e.status,
        qr_data_url: e.status === 'waiting_qr' ? e.qr : null,
        linked_number: e.status === 'linked' ? e.linked : null,
      };
    }
    // Before restoreAll (or for an owner never started) the row is all we know. A waiting_qr row
    // without a socket is a leftover of a crash: the QR is gone.
    const row = readRow(owner);
    const status = row && row.status !== 'waiting_qr' ? row.status : 'unlinked';
    return { owner, status, qr_data_url: null, linked_number: status === 'linked' ? (row?.linked_number ?? null) : null };
  }

  function hasPairedCreds(owner: WaOwner): boolean {
    try {
      const creds = JSON.parse(readFileSync(join(authDir(owner), 'creds.json'), 'utf8')) as { me?: unknown };
      return Boolean(creds.me);
    } catch {
      return false;
    }
  }

  function route(e: Entry, msg: WaInbound): void {
    // Owner comes from the socket the message arrived on, never from the adapter's payload.
    const m: WaInbound = { ...msg, owner: e.owner };
    opts.onBusinessMessage(m).catch((err: unknown) => deps.log.error({ owner: e.owner, err: errName(err) }, 'business message failed'));
  }

  function scheduleReconnect(e: Entry): void {
    if (e.timer) return;
    e.attempts += 1;
    const delay = Math.min(baseMs * 2 ** (e.attempts - 1), maxMs);
    e.timer = setTimeout(() => {
      e.timer = null;
      connect(e).catch((err: unknown) => {
        deps.log.error({ owner: e.owner, err: errName(err) }, 'whatsapp reconnect failed');
        scheduleReconnect(e);
      });
    }, delay);
    e.timer.unref?.();
  }

  async function onEvent(e: Entry, generation: number, ev: SocketEvent): Promise<void> {
    if (generation !== e.generation) return;
    switch (ev.type) {
      case 'message':
        route(e, ev.msg);
        return;
      case 'qr': {
        const url = await QRCode.toDataURL(ev.qr, { margin: 1, width: 320 });
        if (generation !== e.generation) return;
        e.qr = url;
        if (e.status !== 'linked') e.status = 'waiting_qr';
        saveRow(e);
        return;
      }
      case 'open':
        e.status = 'linked';
        e.open = true;
        e.qr = null;
        e.linked = ev.number;
        e.attempts = 0;
        saveRow(e);
        deps.log.info({ owner: e.owner }, 'whatsapp linked');
        return;
      case 'close': {
        const dead = e.socket;
        e.socket = null;
        e.open = false;
        dead?.close();
        e.qr = null;
        if (ev.reason === 'logged_out') {
          // WhatsApp revoked the device: the creds are useless, the page offers Relink.
          e.generation += 1;
          wipeAuth(e.owner);
          e.status = 'logged_out';
          e.linked = null;
          saveRow(e);
          deps.log.warn({ owner: e.owner }, 'whatsapp logged out by WhatsApp');
        } else if (ev.reason === 'restart_required') {
          // Expected right after a QR scan: reopen with the freshly saved creds.
          connect(e).catch((err: unknown) => {
            deps.log.error({ owner: e.owner, err: errName(err) }, 'whatsapp restart failed');
            scheduleReconnect(e);
          });
        } else if (e.status === 'waiting_qr') {
          // The QR expired unscanned: back to unlinked so the page offers a fresh Link.
          e.generation += 1;
          wipeAuth(e.owner);
          e.status = 'unlinked';
          saveRow(e);
        } else {
          deps.log.warn({ owner: e.owner }, 'whatsapp disconnected, reconnecting');
          scheduleReconnect(e);
        }
        return;
      }
    }
  }

  async function connect(e: Entry): Promise<void> {
    e.generation += 1;
    const generation = e.generation;
    mkdirSync(authRoot, { recursive: true });
    const socket = await opts.socketFactory({
      owner: e.owner,
      authDir: authDir(e.owner),
      readOnly: false,
      onEvent: (ev) => {
        onEvent(e, generation, ev).catch((err: unknown) => {
          deps.log.error({ owner: e.owner, err: errName(err) }, 'whatsapp event failed');
        });
      },
    });
    if (generation !== e.generation) {
      // Unlinked or stopped while the factory was still connecting.
      socket.close();
      return;
    }
    e.socket = socket;
  }

  async function start(e: Entry, status: WaSessionStatus): Promise<void> {
    e.status = status;
    e.qr = null;
    e.attempts = 0;
    saveRow(e);
    e.starting = connect(e)
      .catch((err: unknown) => {
        deps.log.error({ owner: e.owner, err: errName(err) }, 'whatsapp start failed');
        if (e.status === 'linked') scheduleReconnect(e);
        else {
          e.status = 'unlinked';
          saveRow(e);
          throw err;
        }
      })
      .finally(() => {
        e.starting = null;
      });
    await e.starting;
  }

  return {
    businessSocket() {
      const e = entries.get('business');
      return e?.open ? e.socket : null;
    },

    async link(owner) {
      if (owner !== 'business') throw new Error('invalid_owner');
      const e = entryFor(owner);
      if (e.starting) await e.starting.catch(() => {});
      if (e.status === 'linked' || (e.status === 'waiting_qr' && e.socket)) return toView(owner);
      await start(e, hasPairedCreds(owner) ? 'linked' : 'waiting_qr');
      return toView(owner);
    },

    qr: (owner) => toView(owner).qr_data_url,
    status: toView,

    async unlink(owner) {
      if (owner !== 'business') throw new Error('invalid_owner');
      const e = entryFor(owner);
      // Bump first: the close event our own logout triggers must not be read as WhatsApp's.
      e.generation += 1;
      if (e.timer) clearTimeout(e.timer);
      e.timer = null;
      const socket = e.socket;
      e.socket = null;
      e.open = false;
      if (socket) {
        await socket.logout().catch(() => {});
        socket.close();
      }
      wipeAuth(owner);
      e.status = 'unlinked';
      e.qr = null;
      e.linked = null;
      saveRow(e);
      return toView(owner);
    },

    async restoreAll() {
      // Directories of other owners (agent sessions of earlier versions) are left alone.
      if (!existsSync(authDir('business'))) return;
      if (!hasPairedCreds('business')) {
        // A QR that was never scanned leaves a creds-less directory behind.
        wipeAuth('business');
        return;
      }
      try {
        await start(entryFor('business'), 'linked');
      } catch (err: unknown) {
        deps.log.error({ owner: 'business', err: errName(err) }, 'whatsapp restore failed');
      }
    },

    async stopAll() {
      for (const e of entries.values()) {
        e.generation += 1;
        if (e.timer) clearTimeout(e.timer);
        e.timer = null;
        e.socket?.close();
        e.socket = null;
        e.open = false;
      }
    },
  };
}

/** Error names only: messages from the socket layer may carry message content. */
function errName(err: unknown): string {
  return err instanceof Error ? err.name : 'error';
}
