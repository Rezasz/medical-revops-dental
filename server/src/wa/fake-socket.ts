// Test double for SocketFactory (used by the wa/ and route tests; never wired in production).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WaOwner } from '../contracts.js';
import { realNowMs } from '../lib/clock.js';
import type { SocketEvent, SocketFactory, SocketFactoryArgs, WaSocket } from './socket.js';

export class FakeSocket implements WaSocket {
  sent: { phone: string; text: string; id: string; at: number }[] = [];
  typing: { phone: string; at: number }[] = [];
  onWaChecks: string[] = [];
  notOnWhatsApp = new Set<string>();
  loggedOut = false;
  closed = false;
  failLogout = false;
  /** every call to a send path, to prove observer sockets are never asked to send */
  sendAttempts = 0;
  constructor(readonly args: SocketFactoryArgs) {}

  emit(event: SocketEvent): void {
    this.args.onEvent(event);
  }

  async sendText(phone: string, text: string, id: string): Promise<void> {
    this.sendAttempts += 1;
    if (this.args.readOnly) throw new Error('read_only_socket');
    this.sent.push({ phone, text, id, at: realNowMs() });
  }

  async sendTyping(phone: string): Promise<void> {
    this.sendAttempts += 1;
    if (this.args.readOnly) throw new Error('read_only_socket');
    this.typing.push({ phone, at: realNowMs() });
  }

  async isOnWhatsApp(phone: string): Promise<boolean> {
    this.sendAttempts += 1;
    if (this.args.readOnly) throw new Error('read_only_socket');
    this.onWaChecks.push(phone);
    return !this.notOnWhatsApp.has(phone);
  }

  async logout(): Promise<void> {
    if (this.failLogout) throw new Error('not connected');
    this.loggedOut = true;
  }

  close(): void {
    this.closed = true;
  }
}

export interface FakeSocketFactory {
  factory: SocketFactory;
  /** all sockets created for the owner, oldest first */
  sockets: Map<WaOwner, FakeSocket[]>;
  last(owner: WaOwner): FakeSocket;
}

/** Writes creds.json like Baileys does once paired, so restoreAll treats the directory as linked. */
export function writePairedCreds(authDir: string): void {
  mkdirSync(authDir, { recursive: true });
  writeFileSync(join(authDir, 'creds.json'), JSON.stringify({ me: { id: 'x' } }));
}

export function fakeSocketFactory(opts: { failWith?: () => Error | null } = {}): FakeSocketFactory {
  const sockets = new Map<WaOwner, FakeSocket[]>();
  return {
    sockets,
    async factory(args) {
      const err = opts.failWith?.();
      if (err) throw err;
      mkdirSync(args.authDir, { recursive: true });
      const s = new FakeSocket(args);
      sockets.set(args.owner, [...(sockets.get(args.owner) ?? []), s]);
      return s;
    },
    last(owner) {
      const list = sockets.get(owner);
      const s = list?.[list.length - 1];
      if (!s) throw new Error(`no socket for ${owner}`);
      return s;
    },
  };
}
