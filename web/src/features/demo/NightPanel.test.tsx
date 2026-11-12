import type { NightView } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NightPanelView, type NightData } from './NightPanel';

const FROM = '2026-11-10T23:30:00.000Z';
const TO = '2026-11-11T14:00:00.000Z';
const night = (over: Partial<NightView> = {}): NightView => ({
  id: 'night_a1',
  state: 'running',
  from: FROM,
  to: TO,
  at: '2026-11-11T02:30:00.000Z',
  started_at: '2026-11-10T22:00:00.000Z',
  finished_at: null,
  error: null,
  counts: { sent: 42, reply: 7, booked: 4, handoff: 1, opt_out: 1, job: 1 },
  pips: [
    { at: '2026-11-11T00:00:00.000Z', kind: 'sent', n: 10 },
    { at: '2026-11-11T00:15:00.000Z', kind: 'booked', n: 1 },
    { at: '2026-11-11T02:30:00.000Z', kind: 'handoff', n: 1 },
  ],
  ...over,
});
const READY: NightData['available'] = { ok: true, from: FROM, to: TO };
const view = (data: NightData | null, over: Partial<Parameters<typeof NightPanelView>[0]> = {}): string =>
  renderToStaticMarkup(
    <NightPanelView data={data} error={null} confirming={false} busy={false} actionError={null} onAsk={() => undefined} onCancel={() => undefined} onConfirm={() => undefined} {...over} />,
  );

describe('the Play the night panel', () => {
  it('is disabled with its reason as a sentence when blocked, and enabled when ready', () => {
    const blocked = view({ night: null, available: { ok: false, reason: 'outreach_paused' } });
    expect(blocked).toContain('Outreach is paused. Resume it before playing the night.');
    expect(blocked).toMatch(/<button[^>]*disabled[^>]*>Play the night/);
    const ready = view({ night: null, available: READY });
    expect(ready).not.toContain('disabled');
    expect(ready).not.toContain('night-strip');
  });

  it('asks for confirmation with the times, and only then offers to play', () => {
    const html = view({ night: null, available: READY }, { confirming: true });
    expect(html).toContain('Play the night? Demo time jumps to Tue, Nov 10, 4:30 PM and runs to Wed, Nov 11, 7:00 AM.');
    expect(html).toContain('Cancel');
  });

  it('shows the strip while running: marker clock, pips with their words, the counter line', () => {
    const html = view({ night: night(), available: { ok: false, reason: 'running' } });
    expect(html).toContain('7:30 PM'); // the marker
    expect(html).toContain('title="5:00 PM · 10 texts sent"');
    expect(html).toContain('title="5:15 PM · 1 booked"');
    expect(html).toContain('night-pip--success');
    expect(html).toContain('42 texts sent · 7 replies · 4 booked · 1 handed to staff · 1 opted out');
    expect(html).toContain('A night is already playing.');
    expect(html).not.toContain('Open Today');
  });

  it('ends in the morning with Open Today, and a stopped night says where it stopped', () => {
    const done = view({ night: night({ state: 'done', at: TO, finished_at: '2026-11-10T22:01:00.000Z' }), available: READY });
    expect(done).toContain('Good morning. The night is over.');
    expect(done).toContain('href="/today"');
    const failed = view({ night: night({ state: 'failed', error: 'MocksAdminError' }), available: READY });
    expect(failed).toContain('The night stopped at 7:30 PM. The demo systems did not answer.');
    expect(failed).not.toContain('Open Today');
    const cut = view({ night: night({ state: 'interrupted' }), available: READY });
    expect(cut).toContain('The night was interrupted at 7:30 PM. Play it again to carry on.');
  });

  it('shows an error when it cannot load, and holds its place while loading', () => {
    expect(view(null, { error: 'forbidden' })).toContain('forbidden');
    expect(view(null)).toContain('Loading');
  });
});
