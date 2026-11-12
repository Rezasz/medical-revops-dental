import type { ExceptionActionResult, ExceptionView } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { ActionFormView, createFormDriver, type FormUi } from './ActionForm';
import type { ExceptionCalls } from './api';
import { ANNOTATE, ANNOTATE_FIELDS, FROB_RESOLVED, fakeCalls } from './fixtures';
import { canConfirm } from './model';

const PREVIEW = [{ label: 'The item', value: 'Closes as annotated' }];
const done = (over: Partial<Extract<ExceptionActionResult, { ok: true }>> = {}): ExceptionActionResult => ({ ok: true, outcome: 'annotated', dry_run: false, preview: null, fill: null, view: FROB_RESOLVED, ...over });
/** Answers a dry run with a preview and a real run with the resolved view. */
const previewing = (): ExceptionCalls['run'] => async (_id, _name, body) => (body.dry_run ? done({ dry_run: true, preview: PREVIEW }) : done());

function rig(run: ExceptionCalls['run'], action = ANNOTATE) {
  const { calls, seen } = fakeCalls({ run });
  const views: ExceptionView[] = [];
  const stale: string[] = [];
  const driver = createFormDriver({ id: 7, action, calls, onDone: (v) => views.push(v), onStale: (c) => stale.push(c) });
  return { driver, seen, views, stale, ui: () => driver.store.get() };
}
const type = (d: ReturnType<typeof rig>['driver'], text = 'Call back') => d.edit('note', text);

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe('the action form: Preview before Confirm', () => {
  it('Preview sends a dry run; Confirm sends the same input and no dry_run', async () => {
    const r = rig(previewing());
    expect(r.ui().input).toEqual({ note: '', other: '', tone: 'warm', queue: '', tags: ['y'], due: '2026-11-20' });
    type(r.driver);
    await r.driver.preview();
    expect(r.seen.run).toHaveLength(1);
    expect(r.seen.run[0]).toEqual({ id: 7, name: 'annotate', body: { input: { note: 'Call back', tone: 'warm', tags: ['y'], due: '2026-11-20' }, dry_run: true } });
    expect(r.ui().preview).toEqual(PREVIEW);
    expect(r.views).toEqual([]);
    await r.driver.confirm();
    expect(r.seen.run).toHaveLength(2);
    expect(r.seen.run[1]?.body).toEqual({ input: { note: 'Call back', tone: 'warm', tags: ['y'], due: '2026-11-20' } });
    expect('dry_run' in (r.seen.run[1]?.body ?? {})).toBe(false);
    expect(r.views).toEqual([FROB_RESOLVED]);
  });

  it('editing a field after a preview clears it, and Confirm needs a fresh Preview', async () => {
    const r = rig(previewing());
    type(r.driver);
    await r.driver.preview();
    expect(r.ui().preview).not.toBeNull();
    r.driver.edit('note', 'Something else');
    expect(r.ui().preview).toBeNull();
    await r.driver.confirm();
    expect(r.seen.run).toHaveLength(1); // nothing real was sent for input nobody previewed
    expect(r.views).toEqual([]);
    await r.driver.preview();
    await r.driver.confirm();
    expect(r.seen.run.map((c) => 'dry_run' in c.body)).toEqual([true, true, false]);
    expect(r.seen.run[2]?.body.input?.note).toBe('Something else');
  });

  it('Confirm with no preview at all sends nothing', async () => {
    const r = rig(previewing());
    type(r.driver);
    await r.driver.confirm();
    expect(r.seen.run).toEqual([]);
  });

  it('a preview that comes back after the person edited is dropped', async () => {
    let release: (r: ExceptionActionResult) => void = () => undefined;
    const r = rig(() => new Promise((res) => (release = res)));
    type(r.driver);
    const pending = r.driver.preview();
    r.driver.edit('note', 'Changed meanwhile');
    release(done({ dry_run: true, preview: PREVIEW }));
    await pending;
    expect(r.ui().preview).toBeNull();
    expect(r.ui().busy).toBeNull();
  });

  it('a dry run with no preview shows nothing to preview and waits for Confirm', async () => {
    const r = rig(async (_i, _n, body) => done({ dry_run: body.dry_run === true, preview: null }));
    type(r.driver);
    await r.driver.preview();
    // Preview never writes: one request, and it was a dry run. Nothing was handed back.
    expect(r.seen.run.map((c) => c.body.dry_run === true)).toEqual([true]);
    expect(r.views).toEqual([]);
    expect(canConfirm(r.ui())).toBe(true);
    expect(renderToStaticMarkup(<ActionFormView action={ANNOTATE} ui={r.ui()} driver={r.driver} />)).toContain('Nothing to preview.');
    await r.driver.confirm();
    expect(r.seen.run.map((c) => c.body.dry_run === true)).toEqual([true, false]);
    expect(r.views).toEqual([FROB_RESOLVED]);
  });

  it('a field that breaks its own rules stops Preview before anything is sent', async () => {
    const r = rig(previewing());
    type(r.driver, 'ab');
    await r.driver.preview();
    expect(r.seen.run).toEqual([]);
    expect(r.ui().showErrors).toBe(true);
    expect(r.ui().notice?.tone).toBe('error');
  });

  it('a double click on Confirm acts once', async () => {
    const r = rig(previewing());
    type(r.driver);
    await r.driver.preview();
    await Promise.all([r.driver.confirm(), r.driver.confirm()]);
    expect(r.seen.run.filter((c) => !c.body.dry_run)).toHaveLength(1);
  });
});

describe('Draft with AI', () => {
  const draftField = ANNOTATE_FIELDS[0] as (typeof ANNOTATE_FIELDS)[number];

  it('runs the field\'s draft action as a dry run and fills that field and no other', async () => {
    const r = rig(async () => done({ dry_run: true, fill: { note: 'Drafted words', other: 'NOT HERE', tone: 'brisk' } }));
    r.driver.edit('other', 'mine');
    await r.driver.draft(draftField);
    expect(r.seen.run).toHaveLength(1);
    expect(r.seen.run[0]?.name).toBe('compose');
    expect(r.seen.run[0]?.body.dry_run).toBe(true);
    expect(r.ui().input).toEqual({ note: 'Drafted words', other: 'mine', tone: 'warm', queue: '', tags: ['y'], due: '2026-11-20' });
    expect(r.ui().notice).toBeNull();
    expect(r.views).toEqual([]);
  });

  it('a draft that holds nothing leaves the field as it was, with a notice', async () => {
    const r = rig(async () => done({ dry_run: true, fill: null }));
    type(r.driver, 'my own words');
    await r.driver.draft(draftField);
    expect(r.ui().input.note).toBe('my own words');
    expect(r.ui().notice?.tone).toBe('info');
    expect(r.ui().notice?.text).toBeTruthy();
  });

  it('a draft clears a preview, since the field changed', async () => {
    const r = rig(async (_i, name, body) => (name === 'compose' ? done({ dry_run: true, fill: { note: 'Drafted words' } }) : body.dry_run ? done({ dry_run: true, preview: PREVIEW }) : done()));
    type(r.driver);
    await r.driver.preview();
    expect(r.ui().preview).not.toBeNull();
    await r.driver.draft(draftField);
    expect(r.ui().preview).toBeNull();
  });
});

describe('a refusal', () => {
  it.each(['busy', 'state', 'invalid', 'unavailable', 'still_listed', 'conflict'])('%s: shows its message, keeps the input and the preview, logs only the code', async (code) => {
    const MESSAGE = 'Secret words about Zephyra Quill must stay off the console.';
    const r = rig(async (_i, _n, body) => {
      if (body.dry_run) return done({ dry_run: true, preview: PREVIEW });
      throw new ApiError(409, code, MESSAGE);
    });
    type(r.driver, 'Private note text');
    r.driver.edit('tone', 'brisk');
    await r.driver.preview();
    const before = r.ui().input;
    await r.driver.confirm();
    expect(r.ui().notice).toEqual({ tone: 'error', text: MESSAGE });
    expect(r.ui().input).toEqual(before);
    expect(r.ui().input.note).toBe('Private note text');
    expect(r.ui().preview).toEqual(PREVIEW);
    expect(r.views).toEqual([]);
    expect(r.stale).toEqual(['busy', 'state'].includes(code) ? [code] : []);
    expect(warn).toHaveBeenCalledWith('exception action refused', code);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Zephyra');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Private note');
  });

  it('a refused Preview keeps the input too, and leaves nothing to Confirm', async () => {
    const r = rig(async () => ({ ok: false, error: 'invalid', message: 'invalid: note' }));
    type(r.driver);
    await r.driver.preview();
    expect(r.ui().notice).toEqual({ tone: 'error', text: 'invalid: note' });
    expect(r.ui().input.note).toBe('Call back');
    expect(r.ui().preview).toBeNull();
  });

  it('a network failure reads as its own code', async () => {
    const r = rig(async () => {
      throw new TypeError('Failed to fetch');
    });
    type(r.driver);
    await r.driver.preview();
    expect(warn).toHaveBeenCalledWith('exception action refused', 'network');
    expect(r.ui().notice?.tone).toBe('error');
  });
});

describe('the form as drawn', () => {
  const draw = (over: Partial<FormUi> = {}, action = ANNOTATE): string => {
    const r = rig(previewing(), action);
    return renderToStaticMarkup(<ActionFormView action={action} ui={{ ...r.ui(), ...over }} driver={r.driver} />);
  };

  it('has a control for every field type, and Draft with AI beside the one that has a draft action', () => {
    const html = draw();
    expect(html).toContain('<textarea');
    expect(html).toContain('type="date"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('<select'); // five options
    expect(html).toContain('class="segmented"'); // three options
    expect(html.match(/Draft with AI/g)).toHaveLength(1);
    expect(html.indexOf('Draft with AI')).toBeGreaterThan(html.indexOf('Note'));
    expect(html.indexOf('Draft with AI')).toBeLessThan(html.indexOf('Other note'));
    // Defaults show.
    expect(html).toContain('value="2026-11-20"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>Warm</);
  });

  it('Confirm is off until a preview is shown, and the preview rows are text', () => {
    expect(draw()).toMatch(/<button[^>]*disabled[^>]*>Confirm/);
    const html = draw({ preview: [{ label: 'The <b>item</b>', value: 'Closes <i>now</i>' }] });
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Confirm/);
    expect(html).toContain('The &lt;b&gt;item&lt;/b&gt;');
    expect(html).not.toContain('<i>now</i>');
  });

  it('shows a refusal in an error notice and says what is wrong with a field once Preview was tried', () => {
    const html = draw({ notice: { tone: 'error', text: 'Someone is already working on this item.' }, showErrors: true });
    expect(html).toContain('notice--error');
    expect(html).toContain('Someone is already working on this item.');
    expect(html).toContain('At least 3 characters');
  });

  it('says what Confirm will do when the action has a confirm sentence', () => {
    const html = draw({}, { name: 'sign', label: 'Sign off', primary: false, confirm: 'Sign this off?', fields: [{ name: 'why', label: 'Why', type: 'text', min: 1 }] });
    expect(html).toContain('Sign this off?');
  });
});
