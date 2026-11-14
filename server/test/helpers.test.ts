import { describe, expect, it } from 'vitest';
import { captureLogger } from './helpers.js';

describe('captureLogger', () => {
  it("captureLogger's text() leaves out pino's time, pid and hostname, and keeps every app field", () => {
    const cap = captureLogger();
    cap.log.info({ conversation: 7, outcome: 'sent' }, 'zephyrine checked');
    const text = cap.text();
    expect(text).not.toContain('"time":');
    expect(text).not.toContain('"pid":');
    expect(text).not.toContain('"hostname":');
    expect(text).toContain('"conversation":7');
    expect(text).toContain('"outcome":"sent"');
    expect(text).toContain('zephyrine checked');
    // lines() stays the raw record.
    expect(cap.lines()[0]).toHaveProperty('time');
    expect(cap.lines()[0]).toHaveProperty('pid');
  });

  it("captureLogger's text() keeps an app field that shares a name with one of pino's own", () => {
    const cap = captureLogger();
    cap.log.info({ time: 'zephyrine-time', hostname: 'zephyrine-host', msg: 'zephyrine-msg' }, 'checked');
    const text = cap.text();
    expect(text).toContain('zephyrine-time');
    expect(text).toContain('zephyrine-host');
    expect(text).toContain('zephyrine-msg');
    // pino's own numeric time is still gone
    expect(text).not.toMatch(/"time":\d/);
    expect(text).not.toMatch(/"pid":/);
  });
});
