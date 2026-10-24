import type { WaInbound, WaOwner } from '../contracts.js';

/** Events a socket reports to the session manager. Nothing Baileys-specific crosses this seam. */
export type SocketEvent =
  | { type: 'qr'; qr: string }
  | { type: 'open'; /** E.164 of the linked account, null when it cannot be read */ number: string | null }
  | { type: 'close'; reason: 'logged_out' | 'restart_required' | 'other' }
  | { type: 'message'; msg: WaInbound };

export interface WaSocket {
  /** Sends plain text. The id is chosen by the caller so the fromMe echo can be recognised. */
  sendText(phone: string, text: string, messageId: string): Promise<void>;
  /** Shows "typing…" in the chat with this number. */
  sendTyping(phone: string): Promise<void>;
  isOnWhatsApp(phone: string): Promise<boolean>;
  /** Tells WhatsApp to drop this linked device. Rejects when the socket is not connected. */
  logout(): Promise<void>;
  /** Ends the connection without logging out (shutdown, reconnect). */
  close(): void;
}

export interface SocketFactoryArgs {
  owner: WaOwner;
  /** Directory holding this owner's auth state; the factory creates it. */
  authDir: string;
  /**
   * Agent sockets are observers: the socket must refuse every send path, not only be unused.
   */
  readOnly: boolean;
  onEvent(event: SocketEvent): void;
}

/** Creates a connecting socket. The only place that knows about Baileys. */
export type SocketFactory = (args: SocketFactoryArgs) => Promise<WaSocket>;

const AGENT_OWNER = /^agent:([1-9]\d{0,9})$/;
const AGENT_DIR = /^agent-([1-9]\d{0,9})$/;

export function isWaOwner(value: unknown): value is WaOwner {
  return value === 'business' || (typeof value === 'string' && AGENT_OWNER.test(value));
}

/** `agent:7` → `agent-7`; the directory name never contains input-controlled path parts. */
export function authDirName(owner: WaOwner): string {
  return owner === 'business' ? 'business' : owner.replace(':', '-');
}

export function ownerFromDirName(name: string): WaOwner | null {
  if (name === 'business') return 'business';
  const m = AGENT_DIR.exec(name);
  return m ? (`agent:${Number(m[1])}` as WaOwner) : null;
}

export function agentIdOf(owner: WaOwner): number | null {
  const m = AGENT_OWNER.exec(owner);
  return m ? Number(m[1]) : null;
}
