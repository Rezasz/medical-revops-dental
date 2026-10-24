import { describe, expect, it } from 'vitest';
import { POLL_MS, shouldPoll, waView } from './waState';

describe('shouldPoll', () => {
  it('polls only while waiting for the scan', () => {
    expect(shouldPoll('waiting_qr')).toBe(true);
    expect(shouldPoll('unlinked')).toBe(false);
    expect(shouldPoll('linked')).toBe(false);
    expect(shouldPoll('logged_out')).toBe(false);
  });
  it('polls every 2 s', () => expect(POLL_MS).toBe(2000));
});

describe('waView', () => {
  it('maps each status to one screen', () => {
    expect(waView({ status: 'unlinked', mismatch: false })).toBe('link');
    expect(waView({ status: 'waiting_qr', mismatch: false })).toBe('qr');
    expect(waView({ status: 'linked', mismatch: false })).toBe('linked');
    expect(waView({ status: 'logged_out', mismatch: false })).toBe('relink');
  });
  it('shows the mismatch screen only for a linked session', () => {
    expect(waView({ status: 'linked', mismatch: true })).toBe('mismatch');
    expect(waView({ status: 'waiting_qr', mismatch: true })).toBe('qr');
  });
});
