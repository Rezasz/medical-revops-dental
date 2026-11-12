import type { KnowledgeDoc } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { checkFile, FILE_TOO_BIG, FILE_WRONG_TYPE, lastReadLabel, SOURCE_LABELS, sourceLine, statusOf } from './model';

// A demo jump: the browser says Mon Nov 9, 10:00 in Phoenix; the server is on Wed Nov 11, 10:00.
const serverTwoDaysAhead = (): void => {
  const browser = Date.parse('2026-11-09T17:00:00.000Z');
  vi.useFakeTimers();
  vi.setSystemTime(browser);
  noteServerTime('2026-11-11T17:00:00.000Z', browser);
};
afterEach(() => {
  vi.useRealTimers();
  resetServerTime();
});

const doc = (over: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({
  id: 1,
  title: 'Location and parking',
  source: 'text',
  source_name: null,
  enabled: true,
  status: 'synced',
  review_every_days: 180,
  reviewed_at: '2026-11-10T13:00:00.000Z',
  read_at: '2026-11-10T13:00:00.000Z',
  chunks: 3,
  chars: 900,
  ...over,
});

describe('knowledge page words', () => {
  it('status, source and last-read labels', () => {
    expect(statusOf(doc())).toEqual({ label: 'Synced', tone: 'success' });
    expect(statusOf(doc({ status: 'processing' }))).toEqual({ label: 'Processing', tone: 'accent' });
    expect(statusOf(doc({ status: 'out_of_date' }))).toEqual({ label: 'Out of date', tone: 'danger' });
    // Off wins: a switched-off document never answers, whatever its review date.
    expect(statusOf(doc({ status: 'out_of_date', enabled: false }))).toEqual({ label: 'Off', tone: 'muted' });

    expect(SOURCE_LABELS).toEqual({ text: 'Pasted text', file: 'Text file', pdf: 'PDF text', website: 'Web page' });
    expect(sourceLine(doc())).toBe('Pasted text');
    expect(sourceLine(doc({ source: 'pdf', source_name: 'policies-2025.pdf' }))).toBe('policies-2025.pdf');

    // In the practice's zone (Phoenix, UTC−7): 06:00 there is 13:00Z.
    const now = new Date('2026-11-10T22:30:00.000Z'); // 15:30 in Phoenix, Tuesday Nov 10
    expect(lastReadLabel('2026-11-10T13:00:00.000Z', now)).toBe('Today, 06:00');
    // 06:30Z on the 11th is still the 10th in Phoenix (23:30).
    expect(lastReadLabel('2026-11-11T06:30:00.000Z', new Date('2026-11-11T06:45:00.000Z'))).toBe('Today, 23:30');
    expect(lastReadLabel('2026-10-21T16:00:00.000Z', now)).toBe('Oct 21');
    expect(lastReadLabel('2025-08-03T16:00:00.000Z', now)).toBe('Aug 3, 2025');
    expect(lastReadLabel(null, now)).toBe('Never');
    expect(lastReadLabel('2026-11-10T13:00:00.000Z', now, 'processing')).toBe('Reading…');
  });

  it('a file over 200 KB or of another type is refused before upload', () => {
    const KB = 1024;
    expect(checkFile({ name: 'policies.txt', size: 200 * KB })).toBeNull();
    expect(checkFile({ name: 'AFTER-CARE.MD', size: 12 })).toBeNull();
    expect(checkFile({ name: 'notes.markdown', size: 12 })).toBe(FILE_WRONG_TYPE);
    expect(checkFile({ name: 'policies.txt', size: 200 * KB + 1 })).toBe(FILE_TOO_BIG);
    expect(checkFile({ name: 'policies.pdf', size: 10 })).toBe(FILE_WRONG_TYPE);
    expect(checkFile({ name: 'notes.docx', size: 10 })).toBe(FILE_WRONG_TYPE);
    expect(checkFile({ name: 'txt', size: 10 })).toBe(FILE_WRONG_TYPE);
    expect(checkFile({ name: 'policies.txt.exe', size: 10 })).toBe(FILE_WRONG_TYPE);
    expect(FILE_TOO_BIG).toContain('200 KB');
  });
});

describe('the server clock in the knowledge list', () => {
  it("'Today' is the server's today", () => {
    serverTwoDaysAhead();
    expect(lastReadLabel('2026-11-11T16:00:00.000Z')).toBe('Today, 09:00');
    expect(lastReadLabel('2026-11-09T16:00:00.000Z')).toBe('Nov 9');
  });
});
