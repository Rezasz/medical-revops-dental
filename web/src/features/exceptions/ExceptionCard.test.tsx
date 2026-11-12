import type { ExceptionActionResult, ExceptionView } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { ExceptionCalls } from './api';
import { createCardDriver, ExceptionCardView, type CardUi } from './ExceptionCard';
import { ANNOTATE, FROB_RESOLVED, FROB_VIEW, fakeCalls, NOW, POLISH, TWIDDLE } from './fixtures';

const ok = (view: ExceptionView = FROB_RESOLVED): ExceptionActionResult => ({ ok: true, outcome: 'twiddled', dry_run: false, preview: null, fill: null, view });

function rig(run: ExceptionCalls['run'] = async () => ok(), get: ExceptionCalls['get'] = async () => FROB_VIEW) {
  const { calls, seen } = fakeCalls({ run, get });
  const driver = createCardDriver({ id: 7, calls, initial: FROB_VIEW });
  return { driver, seen, ui: () => driver.store.get() };
}
const draw = (ui: Partial<CardUi> = {}, view: ExceptionView | null = FROB_VIEW): string => {
  const r = rig();
  return renderToStaticMarkup(<ExceptionCardView ui={{ ...r.ui(), view, ...ui }} driver={r.driver} now={NOW} />);
};

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe('pressing an action', () => {
  it('runs in one click only when it takes no fields and has no confirm sentence', async () => {
    const r = rig();
    await r.driver.press(TWIDDLE.name);
    expect(r.seen.run).toEqual([{ id: 7, name: 'twiddle', body: {} }]);
    expect('dry_run' in (r.seen.run[0]?.body ?? {})).toBe(false);
    expect(r.ui().view).toEqual(FROB_RESOLVED);
    expect(r.ui().pending).toBeNull();
  });

  it('an action with a confirm sentence asks first, and runs only when confirmed', async () => {
    const r = rig();
    await r.driver.press(POLISH.name);
    expect(r.seen.run).toEqual([]);
    expect(r.ui().pending).toEqual({ action: POLISH, mode: 'confirm' });
    await r.driver.confirmPending();
    expect(r.seen.run).toEqual([{ id: 7, name: 'polish', body: {} }]);
    expect(r.ui().view?.resolved).toBe(true);
    expect(r.ui().pending).toBeNull();
  });

  it('an action with fields opens its form and runs nothing', async () => {
    const r = rig();
    await r.driver.press(ANNOTATE.name);
    expect(r.seen.run).toEqual([]);
    expect(r.ui().pending).toEqual({ action: ANNOTATE, mode: 'form' });
    r.driver.cancel();
    expect(r.ui().pending).toBeNull();
  });

  it('a second click while the first is running does nothing', async () => {
    const r = rig();
    await Promise.all([r.driver.press(TWIDDLE.name), r.driver.press(TWIDDLE.name)]);
    expect(r.seen.run).toHaveLength(1);
  });

  it('an action the view does not list is not run', async () => {
    const r = rig();
    await r.driver.press('not_there');
    expect(r.seen.run).toEqual([]);
  });

  it('a form that finishes swaps in the answer\'s view and closes', async () => {
    const r = rig();
    await r.driver.press(ANNOTATE.name);
    r.driver.done(FROB_RESOLVED);
    expect(r.ui().view).toEqual(FROB_RESOLVED);
    expect(r.ui().pending).toBeNull();
  });
});

describe('a refusal on the card', () => {
  it('shows its message, keeps the view, and logs only its code', async () => {
    const MESSAGE = 'The payer for Zephyra Quill did not answer.';
    const r = rig(async () => {
      throw new ApiError(503, 'unavailable', MESSAGE);
    });
    await r.driver.press(TWIDDLE.name);
    expect(r.ui().notice).toBe(MESSAGE);
    expect(r.ui().view).toEqual(FROB_VIEW);
    expect(r.seen.get).toEqual([]);
    expect(warn.mock.calls).toEqual([['exception action refused', 'unavailable']]);
  });

  it.each(['busy', 'state'])('%s reloads the view', async (code) => {
    const fresh: ExceptionView = { ...FROB_VIEW, state_label: 'Changed meanwhile' };
    const r = rig(async () => ({ ok: false, error: code as 'busy' | 'state', message: 'Someone else got there first.' }), async () => fresh);
    await r.driver.press(TWIDDLE.name);
    expect(r.seen.get).toEqual([7]);
    expect(r.ui().view).toEqual(fresh);
    expect(r.ui().notice).toBe('Someone else got there first.');
  });

  it('a confirm step stays open after a refusal, and closes when the reloaded item no longer offers the action', async () => {
    const r = rig(async () => ({ ok: false, error: 'invalid', message: 'invalid: x' }));
    await r.driver.press(POLISH.name);
    await r.driver.confirmPending();
    expect(r.ui().pending?.action.name).toBe('polish');
    expect(r.ui().notice).toBe('invalid: x');
    await r.driver.stale('state');
    expect(r.ui().pending?.action.name).toBe('polish');
    const gone = rig(async () => ({ ok: false, error: 'state', message: 'changed' }), async () => FROB_RESOLVED);
    await gone.driver.press(POLISH.name);
    await gone.driver.confirmPending();
    expect(gone.ui().pending).toBeNull();
    expect(gone.ui().view?.resolved).toBe(true);
  });
});

describe('loading', () => {
  it('reads the item once and shows it', async () => {
    const { calls, seen } = fakeCalls();
    const d = createCardDriver({ id: 7, calls });
    expect(d.store.get().view).toBeNull();
    await d.load();
    expect(seen.get).toEqual([7]);
    expect(d.store.get().view).toEqual(FROB_VIEW);
  });

  it('a failed read says so without the server\'s words, and logs only the code', async () => {
    const { calls } = fakeCalls({ get: async () => { throw new ApiError(404, 'not_found', 'Zephyra Quill is gone'); } });
    const d = createCardDriver({ id: 7, calls });
    await d.load();
    expect(d.store.get().view).toBeNull();
    expect(d.store.get().loadError).toBe("Couldn't load this item.");
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Zephyra');
    expect(warn).toHaveBeenCalledWith('exception load failed', 'not_found');
  });
});

describe('the card as drawn', () => {
  it('the header: the check, the reason, the visit, the patient\'s page and the countdown', () => {
    const html = draw();
    expect(html).toContain('ex-card');
    expect(html).toContain('Frobnicate');
    expect(html).toContain('Doohickey is crooked');
    expect(html).toContain('Visit Thu 8:00 AM');
    expect(html).toContain('href="/patients/p_t001"');
    expect(html).toContain('Zephyra Quill');
    expect(html).toContain('2h left');
  });

  it('the checklist puts the failing line first, and every icon has words for a screen reader', () => {
    const html = draw();
    const at = (s: string) => html.indexOf(s);
    expect(at('Doohickey aligned')).toBeGreaterThan(-1);
    expect(at('Doohickey aligned')).toBeLessThan(at('Widget calibrated'));
    expect(at('Widget calibrated')).toBeLessThan(at('Gizmo present'));
    expect(html).toMatch(/sr-only">Failed</);
    expect(html).toMatch(/sr-only">To do</);
    expect(html).toMatch(/sr-only">Passed</);
    expect(html).toContain('Off by 3 mm');
  });

  it('every value is text: markup in a detail, a fact or a reason is shown as typed', () => {
    const html = draw({}, { ...FROB_VIEW, reason: 'A <script>x</script> reason' });
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;');
    expect(html).toContain('Model &lt;i&gt;Q&lt;/i&gt;');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toMatch(/<(b|i|script)>/);
    expect(html).not.toContain('dangerouslySetInnerHTML');
  });

  it('the facts are label and value rows', () => {
    const html = draw();
    expect(html).toContain('Gadget');
    expect(html).toContain('Serial');
    expect(html).toContain('Z-100');
  });

  it('the actions are buttons, the primary first and filled', () => {
    const html = draw();
    expect(html.indexOf('Twiddle it')).toBeGreaterThan(-1);
    expect(html.indexOf('Twiddle it')).toBeLessThan(html.indexOf('Polish it'));
    expect(html.indexOf('Polish it')).toBeLessThan(html.indexOf('Annotate'));
    expect(html).toMatch(/<button[^>]*class="btn"[^>]*>Twiddle it/);
    expect(html).toMatch(/<button[^>]*class="btn btn--secondary"[^>]*>Polish it/);
  });

  it('a resolved item reads Done with its state and has no actions', () => {
    const html = draw({}, FROB_RESOLVED);
    expect(html).toContain('Done · Polished');
    expect(html).not.toContain('ex-actions');
    expect(html).not.toContain('Twiddle it');
  });

  it('a card with no promise shows no chip, and a view that is not yet loaded shows a spinner', () => {
    expect(draw({}, { ...FROB_VIEW, promise: null })).not.toContain('left');
    const loading = draw({}, null);
    expect(loading).toContain('ex-card');
    expect(loading).toContain('role="status"');
  });

  it('a notice shows the refusal\'s message as an error, and a failed read its own words', () => {
    const html = draw({ notice: 'Someone is already working on this item.' });
    expect(html).toContain('notice--error');
    expect(html).toContain('Someone is already working on this item.');
    expect(draw({ loadError: "Couldn't load this item." }, null)).toContain("Couldn&#x27;t load this item.");
  });

  it('a confirm step shows the sentence, with Confirm and Cancel', () => {
    const html = draw({ pending: { action: POLISH, mode: 'confirm' } });
    expect(html).toContain('Polish this for good?');
    expect(html).toContain('Confirm');
    expect(html).toContain('Cancel');
  });

  it('an open item with no promise still offers its actions: only a resolved item has none', () => {
    const html = draw({}, { ...FROB_VIEW, promise: null });
    expect(html).not.toContain('left');
    expect(html).toContain('ex-actions');
    expect(html.indexOf('Twiddle it')).toBeGreaterThan(-1);
    expect(html.indexOf('Twiddle it')).toBeLessThan(html.indexOf('Polish it'));
    expect(html).toContain('Annotate');
  });
});
