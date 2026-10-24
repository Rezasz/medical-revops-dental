import { describe, expect, it, vi } from 'vitest';
import { captureLogger } from '../../test/helpers.js';
import { toWaSocket, type SendSurface } from './baileys.js';

// The adapter cannot be driven without a real phone; this proves the pinned Baileys build loads
// under Node ESM and exports every name the adapter imports.
describe('baileys adapter load', () => {
  it('loads and builds a factory', async () => {
    const mod = await import('./baileys.js');
    expect(typeof mod.createBaileysFactory(captureLogger().log)).toBe('function');
    const b = await import('@whiskeysockets/baileys');
    expect(typeof b.default).toBe('function');
    expect(typeof b.useMultiFileAuthState).toBe('function');
    expect(typeof b.normalizeMessageContent).toBe('function');
    expect(typeof b.Browsers.ubuntu).toBe('function');
  }, 30_000);
});

function stub(): { sock: SendSurface; calls: string[] } {
  const calls: string[] = [];
  const sock = {
    sendMessage: vi.fn(async () => void calls.push('sendMessage')),
    sendPresenceUpdate: vi.fn(async () => void calls.push('sendPresenceUpdate')),
    onWhatsApp: vi.fn(async () => {
      calls.push('onWhatsApp');
      return [{ jid: 'x@s.whatsapp.net', exists: true }];
    }),
    logout: vi.fn(async () => void calls.push('logout')),
    end: vi.fn(async () => void calls.push('end')),
  };
  return { sock: sock as unknown as SendSurface, calls };
}

describe('toWaSocket send wrapper', () => {
  it('a read-only (agent) socket refuses every send path and never reaches Baileys', async () => {
    const { sock, calls } = stub();
    const ws = toWaSocket(sock, true);
    await expect(ws.sendText('+971551234567', 'x', 'ID1')).rejects.toThrow('read_only_socket');
    await expect(ws.sendTyping('+971551234567')).rejects.toThrow('read_only_socket');
    await expect(ws.isOnWhatsApp('+971551234567')).rejects.toThrow('read_only_socket');
    expect(calls).toEqual([]);
  });

  it('a business socket sends to the phone jid with the id we chose', async () => {
    const { sock } = stub();
    const ws = toWaSocket(sock, false);
    await ws.sendText('+971551234567', 'hello', 'ID1');
    expect(sock.sendMessage).toHaveBeenCalledWith('971551234567@s.whatsapp.net', { text: 'hello' }, { messageId: 'ID1' });
    await ws.sendTyping('+971551234567');
    expect(sock.sendPresenceUpdate).toHaveBeenCalledWith('composing', '971551234567@s.whatsapp.net');
    expect(await ws.isOnWhatsApp('+971551234567')).toBe(true);
  });

  it('logout and close stay available on a read-only socket (unlink must work)', async () => {
    const { sock, calls } = stub();
    const ws = toWaSocket(sock, true);
    await ws.logout();
    ws.close();
    expect(calls).toEqual(['logout', 'end']);
  });
});
