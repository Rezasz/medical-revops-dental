import { randomBytes } from 'node:crypto';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger } from '../../test/helpers.js';
import { createSafeFetch, hostPortOf, MAX_RESPONSE_BYTES } from '../connectors/safeFetch.js';
import type { Logger } from '../deps.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { createMockEmailProvider } from './mockEmail.js';
import { createMockSmsProvider } from './mockSms.js';

const open: RunningMocks[] = [];
afterEach(async () => {
  for (const m of open.splice(0)) await m.close();
});

async function mocksUp(): Promise<RunningMocks> {
  const m = await startMocks({ modules: [messagingModule] });
  open.push(m);
  return m;
}

/** The safe fetch as the registry builds it, with the mock's host:port allowlisted, or nothing allowlisted. */
const fetchFor = (m: RunningMocks | null) =>
  createSafeFetch({ allowHosts: m ? [hostPortOf(new URL(m.url))] : [], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 10_000 });

// The practice's invented number and address; fictional patients.
const PRACTICE_PHONE = '+16025550100';
const PRACTICE_EMAIL = 'frontdesk@example.com';
const PATIENT_PHONE = '+16025550142';
const PATIENT_EMAIL = 'wren.halloway@example.com';

function providers(m: RunningMocks, o: { base?: string; smsKey?: string; emailKey?: string; log?: Logger; allow?: boolean } = {}) {
  const common = { baseUrl: o.base ?? m.url, fetch: fetchFor(o.allow === false ? null : m), log: o.log ?? pino({ level: 'silent' }) };
  return {
    sms: createMockSmsProvider({ ...common, integrationId: 7, from: PRACTICE_PHONE, apiKey: o.smsKey ?? m.ctx.secret('MOCK_SMS_API_KEY') }),
    email: createMockEmailProvider({ ...common, integrationId: 8, from: PRACTICE_EMAIL, apiKey: o.emailKey ?? m.ctx.secret('MOCK_EMAIL_API_KEY') }),
  };
}

describe('mock SMS and email adapters', () => {
  it('SMS and email send through the mock with the API key and return the provider id', async () => {
    const m = await mocksUp();
    const { sms, email } = providers(m);
    expect([sms.channel, sms.from, sms.integrationId]).toEqual(['sms', PRACTICE_PHONE, 7]);
    expect([email.channel, email.from, email.integrationId]).toEqual(['email', PRACTICE_EMAIL, 8]);

    const text = await sms.send(PATIENT_PHONE, { body: 'Your cleaning is Tuesday at 9.' }, { client_ref: 'msg_41' });
    const [smsSeen] = listMockMessages(m.ctx, { channel: 'sms' });
    expect(text.provider_message_id).toBe(smsSeen?.id);
    expect(smsSeen).toMatchObject({ direction: 'outbound', from: PRACTICE_PHONE, to: PATIENT_PHONE, body: 'Your cleaning is Tuesday at 9.', client_ref: 'msg_41' });

    const mail = await email.send(
      PATIENT_EMAIL,
      { body: 'See you on Tuesday.', subject: 'Re: Cleaning question' },
      { client_ref: 'msg_42', in_reply_to: '<m2.thread@example.com>', references: ['<m1.thread@example.com>', '<m2.thread@example.com>'] },
    );
    const [mailSeen] = listMockMessages(m.ctx, { channel: 'email' });
    // The provider's id, which its status events carry; not the RFC Message-ID.
    expect(mail.provider_message_id).toBe(mailSeen?.id);
    expect(mailSeen).toMatchObject({
      direction: 'outbound',
      from: PRACTICE_EMAIL,
      to: PATIENT_EMAIL,
      subject: 'Re: Cleaning question',
      body: 'See you on Tuesday.',
      in_reply_to: '<m2.thread@example.com>',
      client_ref: 'msg_42',
    });

    // An email needs a subject: refused here, before any request.
    await expect(email.send(PATIENT_EMAIL, { body: 'No subject.' })).rejects.toMatchObject({ name: 'ChannelError', code: 'invalid_request' });
    expect(listMockMessages(m.ctx, { channel: 'email' })).toHaveLength(1);
  });

  it('a wrong key is unauthorized, a stopped mock is unavailable, a base URL off the allowlist is blocked', async () => {
    const m = await mocksUp();
    const wrong = randomBytes(24).toString('hex');
    const bad = providers(m, { smsKey: wrong, emailKey: wrong });
    await expect(bad.sms.send(PATIENT_PHONE, { body: 'Hello.' })).rejects.toMatchObject({ name: 'ChannelError', code: 'unauthorized' });
    await expect(bad.email.send(PATIENT_EMAIL, { body: 'Hello.', subject: 'Hello' })).rejects.toMatchObject({ code: 'unauthorized' });

    // Off the allowlist: the mock is on loopback, which no channel may reach unless allowlisted.
    const blocked = providers(m, { allow: false });
    await expect(blocked.sms.send(PATIENT_PHONE, { body: 'Hello.' })).rejects.toMatchObject({ code: 'blocked' });
    await expect(blocked.email.send(PATIENT_EMAIL, { body: 'Hello.', subject: 'Hello' })).rejects.toMatchObject({ code: 'blocked' });
    // No request reached the mock.
    expect(listMockMessages(m.ctx, { channel: 'sms' })).toEqual([]);
    expect(listMockMessages(m.ctx, { channel: 'email' })).toEqual([]);

    const stopped = await mocksUp();
    const gone = providers(stopped);
    await stopped.close();
    open.splice(open.indexOf(stopped), 1);
    await expect(gone.sms.send(PATIENT_PHONE, { body: 'Hello.' })).rejects.toMatchObject({ code: 'unavailable' });
    await expect(gone.email.send(PATIENT_EMAIL, { body: 'Hello.', subject: 'Hello' })).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('the API key and the message never reach the log', async () => {
    const m = await mocksUp();
    const captured = captureLogger();
    const good = providers(m, { log: captured.log });
    await good.sms.send(PATIENT_PHONE, { body: 'Your cleaning is Tuesday at 9.' });
    await good.email.send(PATIENT_EMAIL, { body: 'See you on Tuesday.', subject: 'Cleaning question' });
    const wrong = randomBytes(24).toString('hex');
    const bad = providers(m, { smsKey: wrong, emailKey: wrong, log: captured.log });
    await expect(bad.sms.send(PATIENT_PHONE, { body: 'Your cleaning is Tuesday at 9.' })).rejects.toThrow();
    await expect(bad.email.send(PATIENT_EMAIL, { body: 'See you on Tuesday.', subject: 'Cleaning question' })).rejects.toThrow();

    // Logged by ids, status codes and error classes.
    const lines = captured.lines();
    expect(lines.filter((l) => l.integration_id === 7 || l.integration_id === 8).length).toBeGreaterThanOrEqual(4);
    expect(lines.some((l) => l.status === 401 && l.err_class === 'unauthorized')).toBe(true);
    const text = captured.text();
    for (const secret of [m.ctx.secret('MOCK_SMS_API_KEY'), m.ctx.secret('MOCK_EMAIL_API_KEY'), wrong]) expect(text).not.toContain(secret);
    for (const value of ['Tuesday', 'Cleaning question', '5550142', PATIENT_EMAIL, '5550100', PRACTICE_EMAIL]) expect(text).not.toContain(value);
  });
});
