// The only file that imports Baileys. Thin on purpose: it cannot be unit-tested without a real
// phone, so everything with logic lives in the files around it and is tested through SocketFactory.
import makeWASocket, { Browsers, downloadMediaMessage, normalizeMessageContent, useMultiFileAuthState } from '@whiskeysockets/baileys';
import type { WAMessage } from '@whiskeysockets/baileys';
import { pino } from 'pino';
import type { WaAudio, WaInbound } from '../contracts.js';
import type { Logger } from '../deps.js';
import { phoneDigits } from '../lib/phone.js';
import { chatKindOf, jidServer, phoneFromPnJid } from './jid.js';
import type { SocketFactory, SocketFactoryArgs, WaSocket } from './socket.js';
import { fromRealMs, realNowMs } from '../lib/clock.js';

type Sock = ReturnType<typeof makeWASocket>;

const LOGGED_OUT = 401;
const RESTART_REQUIRED = 515;

export function createBaileysFactory(log: Logger): SocketFactory {
  return async ({ owner, authDir, readOnly, onEvent }: SocketFactoryArgs): Promise<WaSocket> => {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const sock = makeWASocket({
      auth: state,
      browser: Browsers.ubuntu('Medical RevOps'),
      // Silent: Baileys' own logs can carry message content.
      logger: pino({ level: 'silent' }),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    });

    sock.ev.on('creds.update', () => {
      saveCreds().catch((err: unknown) => log.error({ owner, err: err instanceof Error ? err.name : 'error' }, 'saving whatsapp creds failed'));
    });

    sock.ev.on('connection.update', (u) => {
      if (u.qr) onEvent({ type: 'qr', qr: u.qr });
      if (u.connection === 'open') onEvent({ type: 'open', number: ownNumber(sock) });
      if (u.connection === 'close') {
        const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        onEvent({ type: 'close', reason: code === LOGGED_OUT ? 'logged_out' : code === RESTART_REQUIRED ? 'restart_required' : 'other' });
      }
    });

    sock.ev.on('messages.upsert', ({ messages }) => {
      // 'append' carries messages that arrived while we were offline, so both kinds are real.
      void handleUpsert(sock, owner, messages, log, (msg) => onEvent({ type: 'message', msg }));
    });

    return toWaSocket(sock, readOnly);
  };
}

/** What the wrapper needs from a Baileys socket; lets tests hand in a stub. */
export type SendSurface = Pick<Sock, 'sendMessage' | 'sendPresenceUpdate' | 'onWhatsApp' | 'logout' | 'end'>;

/** Agent sockets are observers: every send path refuses, not merely goes unused. */
export function toWaSocket(sock: SendSurface, readOnly: boolean): WaSocket {
  const refuse = (): never => {
    throw new Error('read_only_socket');
  };
  return {
    async sendText(phone, text, messageId) {
      if (readOnly) return refuse();
      await sock.sendMessage(`${phoneDigits(phone)}@s.whatsapp.net`, { text }, { messageId });
    },
    async sendTyping(phone) {
      if (readOnly) return refuse();
      await sock.sendPresenceUpdate('composing', `${phoneDigits(phone)}@s.whatsapp.net`);
    },
    async isOnWhatsApp(phone) {
      if (readOnly) return refuse();
      const res = await sock.onWhatsApp(phoneDigits(phone));
      return res?.[0]?.exists === true;
    },
    logout: () => sock.logout(),
    close() {
      sock.end(undefined).catch(() => {});
    },
  };
}

function ownNumber(sock: Sock): string | null {
  const me = sock.user;
  return phoneFromPnJid(me?.phoneNumber) ?? phoneFromPnJid(me?.id);
}

/** What normalising needs from a Baileys socket; lets tests hand in a stub. */
export type ResolveSurface = Pick<Sock, 'signalRepository'> & Partial<Pick<Sock, 'updateMediaMessage'>>;

/** Hard cap on a downloaded voice note, whatever WhatsApp said its size was. */
const AUDIO_MAX_BYTES = 5 * 1024 * 1024;

function toNumber(v: number | { toNumber(): number } | null | undefined): number | null {
  if (v == null) return null;
  return typeof v === 'number' ? v : v.toNumber();
}

/** Nothing is fetched until the inbound pipeline decides this lead's voice note is worth transcribing. */
function audioOf(sock: ResolveSurface, m: WAMessage, a: NonNullable<ReturnType<typeof normalizeMessageContent>>['audioMessage']): WaAudio {
  return {
    seconds: a?.seconds ?? null,
    bytes: toNumber(a?.fileLength),
    mime: a?.mimetype || 'audio/ogg',
    async download() {
      const reupload = sock.updateMediaMessage;
      // Silent logger: Baileys' own logs can carry message content.
      const ctx = reupload ? { reuploadRequest: reupload, logger: pino({ level: 'silent' }) } : undefined;
      const buf = await downloadMediaMessage(m, 'buffer', {}, ctx);
      if (buf.length > AUDIO_MAX_BYTES) throw new Error('voice note too large');
      return buf;
    },
  };
}

/** One messages.upsert batch, in order. Never rejects. */
export async function handleUpsert(
  sock: ResolveSurface,
  owner: WaInbound['owner'],
  messages: WAMessage[],
  log: Logger,
  onMessage: (msg: WaInbound) => void,
): Promise<void> {
  try {
    for (const m of messages) {
      const msg = await normalise(sock, owner, m, log);
      if (msg) onMessage(msg);
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : 'error';
    // On an agent's phone even "agent N had a message at T" is private: no owner on the line.
    if (owner === 'business') log.error({ owner, err: name }, 'whatsapp message handling failed');
    else log.error({ err: name }, 'agent whatsapp message handling failed');
  }
}

async function resolvePhone(sock: ResolveSurface, key: WAMessage['key']): Promise<string | null> {
  const direct = phoneFromPnJid(key.remoteJid);
  if (direct) return direct;
  const viaAlt = phoneFromPnJid(key.remoteJidAlt);
  if (viaAlt) return viaAlt;
  if (key.remoteJid && jidServer(key.remoteJid).includes('lid')) {
    try {
      return phoneFromPnJid(await sock.signalRepository.lidMapping.getPNForLID(key.remoteJid));
    } catch {
      return null;
    }
  }
  return null;
}

type MediaKind = NonNullable<WaInbound['media_kind']>;

export async function normalise(sock: ResolveSurface, owner: WaInbound['owner'], m: WAMessage, log: Logger): Promise<WaInbound | null> {
  const id = m.key.id;
  if (!id) return null;
  const content = normalizeMessageContent(m.message);
  if (!content) return null;

  let media: MediaKind | null = null;
  let text: string | null = null;
  if (content.conversation) text = content.conversation;
  else if (content.extendedTextMessage) text = content.extendedTextMessage.text ?? null;
  else if (content.audioMessage) media = 'audio';
  else if (content.imageMessage) [media, text] = ['image', content.imageMessage.caption ?? null];
  else if (content.videoMessage) [media, text] = ['video', content.videoMessage.caption ?? null];
  else if (content.documentMessage) [media, text] = ['document', content.documentMessage.caption ?? null];
  else if (content.stickerMessage) media = 'sticker';
  else if (content.locationMessage || content.contactMessage || content.contactsArrayMessage) media = 'other';
  else return null; // reactions, protocol messages, receipts-as-messages, polls…
  if (!text && !media) return null;

  const kind = chatKindOf(m.key.remoteJid);
  const phone = kind === 'user' ? await resolvePhone(sock, m.key) : null;
  if (kind === 'user' && !phone) {
    // Only the server part of the jid is safe to log, and only for the business number: on an
    // agent's phone most such chats are private, and even the line itself would record one.
    if (owner === 'business') log.warn({ owner, server: jidServer(m.key.remoteJid) }, 'whatsapp message dropped: phone not resolved');
    return null;
  }

  const ts = m.messageTimestamp;
  const seconds = typeof ts === 'number' ? ts : (ts?.toNumber() ?? 0);
  return {
    owner,
    wa_message_id: id,
    chat_kind: kind,
    remote_phone: phone,
    from_me: m.key.fromMe === true,
    text,
    media_kind: media,
    timestamp: fromRealMs(seconds > 0 ? seconds * 1000 : realNowMs()).toISOString(),
    // Only a lead's own voice note on the business number: agents' phones are observed, never downloaded from.
    ...(media === 'audio' && owner === 'business' && m.key.fromMe !== true ? { audio: audioOf(sock, m, content.audioMessage) } : {}),
  };
}
