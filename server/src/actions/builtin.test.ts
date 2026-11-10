import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ActionResult } from '../contracts.js';
import { getConversation, listEvents, listMessages, recordInbound, updateConversation } from '../conversations/core.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { runAction } from './run.js';

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.reverse()) c();
  cleanups = [];
});

function setup(): { deps: TestDeps; tmp: TmpDb; id: number } {
  cleanups.push(freezeClock('2026-11-10T10:00:00-07:00'));
  const { deps, tmp } = makeDeps();
  cleanups.push(() => tmp.cleanup());
  createTeam(tmp.db, { key: 'clinical', name: 'Clinical' });
  createLabel(tmp.db, { key: 'post_op', name: 'Post-op', color: '#336699' });
  const id = recordInbound(tmp.db, { channel: 'sms', address: '+16025550142', body: 'Hello' }).conversation.id;
  return { deps, tmp, id };
}

const codeOf = (res: ActionResult): string => (res.ok ? 'ok' : res.error);
const assistant = { actor: { kind: 'assistant' as const }, dryRun: false };

describe('built-in actions', () => {
  it('a note, a label and a priority are written as the actor, and an unknown label is invalid', async () => {
    const { deps, tmp, id } = setup();
    expect(codeOf(await runAction(deps, id, 'add_note', { body: 'Asked for a morning slot' }, assistant))).toBe('ok');
    expect(codeOf(await runAction(deps, id, 'add_label', { label: 'post_op' }, assistant))).toBe('ok');
    expect(codeOf(await runAction(deps, id, 'add_label', { label: 'no_such_label' }, assistant))).toBe('invalid');
    expect(codeOf(await runAction(deps, id, 'set_priority', { priority: 'urgent' }, assistant))).toBe('ok');
    expect(codeOf(await runAction(deps, id, 'set_priority', { priority: 'whenever' }, assistant))).toBe('invalid');
    expect(codeOf(await runAction(deps, id, 'add_note', { body: 'x'.repeat(2001) }, assistant))).toBe('invalid');
    expect(listMessages(tmp.db, id).filter((m) => m.kind === 'note').map((m) => [m.body, m.author_kind])).toEqual([['Asked for a morning slot', 'assistant']]);
    expect(getConversation(tmp.db, id)?.priority).toBe('urgent');
    expect(listEvents(tmp.db, id).filter((e) => e.type === 'label_added').map((e) => e.detail)).toEqual([{ label: 'post_op' }]);
  });

  it('a hand-off sets the team and the priority, and leaves its summary as a private note', async () => {
    const { deps, tmp, id } = setup();
    const res = await runAction(deps, id, 'hand_off', { team: 'clinical', summary: 'Swelling since the extraction', priority: 'urgent' }, { ...assistant, via: 'card:emergency' });
    expect(codeOf(res)).toBe('ok');
    const c = getConversation(tmp.db, id)!;
    expect(c.priority).toBe('urgent');
    expect(tmp.db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(c.team_id)).toBe('clinical');
    expect(listMessages(tmp.db, id).filter((m) => m.kind === 'note').map((m) => m.body)).toEqual(['Swelling since the extraction']);
    expect(listEvents(tmp.db, id).filter((e) => e.type === 'handoff').map((e) => e.detail)).toEqual([{ team: 'clinical', via: 'card:emergency' }]);
    expect(codeOf(await runAction(deps, id, 'hand_off', { team: 'nobody', summary: 'x' }, assistant))).toBe('invalid');
  });

  it('verify_identity needs a name with the date of birth, and the number on file needs a phone number', async () => {
    const { deps, tmp, id } = setup();
    const email = recordInbound(tmp.db, { channel: 'email', address: 'visitor@example.com', body: 'Hello' }).conversation.id;
    // The thread's tier is set by identify (none here): with no mirror the number is unknown, so verify is refused.
    expect(codeOf(await runAction(deps, id, 'verify_identity', { first_name: 'Ana', date_of_birth: '1990-01-01' }, assistant))).toBe('not_allowed');
    updateConversation(tmp.db, id, { identity: 'unverified' }, { kind: 'system' });
    expect(codeOf(await runAction(deps, id, 'verify_identity', { date_of_birth: '1990-01-01' }, assistant))).toBe('invalid');
    updateConversation(tmp.db, email, { identity: 'unverified' }, { kind: 'system' });
    expect(codeOf(await runAction(deps, email, 'text_number_on_file', { phone: '555-0142' }, assistant))).toBe('invalid');
    expect(codeOf(await runAction(deps, email, 'text_number_on_file', { phone: '602555014' }, assistant))).toBe('invalid');
  });
});
