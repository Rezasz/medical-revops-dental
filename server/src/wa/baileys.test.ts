import { describe, expect, it, vi } from 'vitest';
import { captureLogger } from '../../test/helpers.js';
import type { WAMessage } from '@whiskeysockets/baileys';
import type { WaInbound } from '../contracts.js';
import { handleUpsert, normalise, toWaSocket, type ResolveSurface, type SendSurface } from './baileys.js';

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

// Minimal WAMessage objects: only the fields normalise reads, checked against Baileys' own types.
function waMsg(remoteJid: string, text = 'SECRET-BODY'): WAMessage {
  return { key: { id: 'WAID1', remoteJid, fromMe: false }, message: { conversation: text }, messageTimestamp: 1_790_000_000 };
}

/** A socket whose LID mapping knows nobody, like a fresh LID-addressed chat. */
const noLidMapping = { signalRepository: { lidMapping: { getPNForLID: async () => null } } } as unknown as ResolveSurface;

describe('privacy of agent sockets in the adapter', () => {
  it('an unresolved LID chat on an agent socket is dropped without a log line', async () => {
    const cap = captureLogger();
    expect(await normalise(noLidMapping, 'agent:7', waMsg('123456789012345@lid'), cap.log)).toBeNull();
    expect(cap.text()).toBe('');
  });

  it('an unresolved LID chat on the business socket is dropped with a warn naming only the jid server', async () => {
    const cap = captureLogger();
    expect(await normalise(noLidMapping, 'business', waMsg('123456789012345@lid'), cap.log)).toBeNull();
    const lines = cap.lines();
    expect(lines).toHaveLength(1);
    const { level, time: _t, pid: _p, hostname: _h, msg: _m, ...fields } = lines[0]!;
    expect(level).toBe(40);
    expect(fields).toEqual({ owner: 'business', server: 'lid' });
    expect(cap.text()).not.toContain('123456789012345');
    expect(cap.text()).not.toContain('SECRET-BODY');
  });

  it('a handling failure on an agent socket logs a line without the owner', async () => {
    const cap = captureLogger();
    const boom = (): void => {
      throw new Error('contains SECRET-BODY');
    };
    await expect(handleUpsert(noLidMapping, 'agent:7', [waMsg('971551234567@s.whatsapp.net')], cap.log, boom)).resolves.toBeUndefined();
    const lines = cap.lines();
    expect(lines).toHaveLength(1);
    const { level, time: _t, pid: _p, hostname: _h, msg: _m, ...fields } = lines[0]!;
    expect(level).toBe(50);
    expect(fields).toEqual({ err: 'Error' });
    expect(cap.text()).not.toContain('agent:7');
    expect(cap.text()).not.toContain('971551234567');
    expect(cap.text()).not.toContain('SECRET-BODY');
  });

  it('a handling failure on the business socket keeps the owner', async () => {
    const cap = captureLogger();
    const boom = (): void => {
      throw new Error('x');
    };
    await handleUpsert(noLidMapping, 'business', [waMsg('971551234567@s.whatsapp.net')], cap.log, boom);
    expect(cap.lines()).toMatchObject([{ level: 50, owner: 'business', err: 'Error' }]);
  });

  it('messages that normalise are handed on in order', async () => {
    const cap = captureLogger();
    const seen: WaInbound[] = [];
    await handleUpsert(
      noLidMapping,
      'agent:7',
      [waMsg('971551234567@s.whatsapp.net', 'one'), waMsg('971551234568@s.whatsapp.net', 'two')],
      cap.log,
      (m) => void seen.push(m),
    );
    expect(seen.map((m) => [m.owner, m.remote_phone, m.text])).toEqual([
      ['agent:7', '+971551234567', 'one'],
      ['agent:7', '+971551234568', 'two'],
    ]);
  });
});

describe('voice notes (LD-20)', () => {
  function voiceMsg(fromMe = false): WAMessage {
    return {
      key: { id: 'WAIDV', remoteJid: '971551234567@s.whatsapp.net', fromMe },
      message: { audioMessage: { seconds: 14, fileLength: 23_456, mimetype: 'audio/ogg; codecs=opus', ptt: true } },
      messageTimestamp: 1_790_000_000,
    };
  }

  it("a lead's voice note on the business number carries its length, size and type, ready to download", async () => {
    const msg = await normalise(noLidMapping, 'business', voiceMsg(), captureLogger().log);
    expect(msg).toMatchObject({ media_kind: 'audio', text: null, audio: { seconds: 14, bytes: 23_456, mime: 'audio/ogg; codecs=opus' } });
    expect(typeof msg!.audio!.download).toBe('function');
  });

  it("never offers a download on an agent's phone, or for a voice note the business phone sent", async () => {
    const log = captureLogger().log;
    expect((await normalise(noLidMapping, 'agent:7', voiceMsg(), log))!.audio).toBeUndefined();
    expect((await normalise(noLidMapping, 'business', voiceMsg(true), log))!.audio).toBeUndefined();
  });
});
