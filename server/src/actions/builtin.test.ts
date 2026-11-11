import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ActionResult } from '../contracts.js';
import { getConversation, listEvents, listMessages, recordInbound, recordOutbound, updateConversation } from '../conversations/core.js';
import { setExplicitPromise } from '../conversations/promises.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { now } from '../lib/clock.js';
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
  createTeam(tmp.db, { key: 'billing', name: 'Billing' });
  createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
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

  describe('a hand-off after an unanswered emergency', () => {
    const emergency = (deps: TestDeps, id: number) =>
      runAction(deps, id, 'hand_off', { team: 'clinical', summary: 'Swelling since the extraction', priority: 'urgent' }, { ...assistant, via: 'card:emergency' });
    const money = (deps: TestDeps, id: number) =>
      runAction(deps, id, 'hand_off', { team: 'billing', summary: 'Asked about a balance', priority: 'normal' }, { ...assistant, via: 'card:money' });
    const teamKey = (tmp: TmpDb, id: number) => tmp.db.prepare('SELECT t.key FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.id = ?').pluck().get(id);
    const lastNote = (tmp: TmpDb, id: number) => listMessages(tmp.db, id).filter((m) => m.kind === 'note').at(-1)?.body;

    it('after an unanswered emergency, a money hand-off keeps Clinical and urgent, and its note names Billing', async () => {
      const { deps, tmp, id } = setup();
      expect(codeOf(await emergency(deps, id))).toBe('ok');
      const res = await money(deps, id);
      expect(res).toMatchObject({ ok: true, value: { handed_off: { team: 'billing' } } });
      const c = getConversation(tmp.db, id)!;
      expect(c.priority).toBe('urgent');
      expect(teamKey(tmp, id)).toBe('clinical');
      expect(lastNote(tmp, id)).toBe('For Billing: Asked about a balance');
      expect(listEvents(tmp.db, id).filter((e) => e.type === 'handoff').map((e) => e.detail)).toEqual([
        { team: 'clinical', via: 'card:emergency' },
        { team: 'billing', via: 'card:money' },
      ]);
    });

    it('a held hand-off to the emergency\'s own team keeps its summary as it is, and one with no priority leaves it', async () => {
      const { deps, tmp, id } = setup();
      await emergency(deps, id);
      expect(codeOf(await runAction(deps, id, 'hand_off', { team: 'clinical', summary: 'Still swollen', priority: 'high' }, { ...assistant, via: 'card:emergency' }))).toBe('ok');
      expect(lastNote(tmp, id)).toBe('Still swollen');
      expect(codeOf(await runAction(deps, id, 'hand_off', { team: 'billing', summary: 'A balance question' }, { ...assistant, via: 'card:money' }))).toBe('ok');
      expect(getConversation(tmp.db, id)?.priority).toBe('urgent');
      expect(teamKey(tmp, id)).toBe('clinical');
    });

    it('a held hand-off may raise the priority', async () => {
      const { deps, tmp, id } = setup();
      await runAction(deps, id, 'hand_off', { team: 'clinical', summary: 'Swelling', priority: 'high' }, { ...assistant, via: 'card:emergency' });
      expect(getConversation(tmp.db, id)?.priority).toBe('high');
      await runAction(deps, id, 'hand_off', { team: 'billing', summary: 'A balance question', priority: 'urgent' }, { ...assistant, via: 'card:money' });
      expect(getConversation(tmp.db, id)?.priority).toBe('urgent');
      expect(teamKey(tmp, id)).toBe('clinical');
    });

    it('set_priority cannot lower an unanswered emergency', async () => {
      const { deps, tmp, id } = setup();
      await emergency(deps, id);
      expect(await runAction(deps, id, 'set_priority', { priority: 'normal' }, assistant)).toMatchObject({ ok: true, value: { priority: 'urgent' } });
      expect(getConversation(tmp.db, id)?.priority).toBe('urgent');
      expect(listEvents(tmp.db, id).filter((e) => e.type === 'priority').map((e) => e.detail)).toEqual([{ from: 'normal', to: 'urgent' }]);
    });

    it('set_priority raises an unanswered emergency, and lowers a priority when none is open', async () => {
      const { deps, tmp, id } = setup();
      await runAction(deps, id, 'hand_off', { team: 'clinical', summary: 'Swelling', priority: 'high' }, { ...assistant, via: 'card:emergency' });
      expect(await runAction(deps, id, 'set_priority', { priority: 'urgent' }, assistant)).toMatchObject({ ok: true, value: { priority: 'urgent' } });
      expect(getConversation(tmp.db, id)?.priority).toBe('urgent');
      const other = recordInbound(tmp.db, { channel: 'sms', address: '+16025550143', body: 'Hello' }).conversation.id;
      await runAction(deps, other, 'set_priority', { priority: 'urgent' }, assistant);
      expect(await runAction(deps, other, 'set_priority', { priority: 'low' }, assistant)).toMatchObject({ ok: true, value: { priority: 'low' } });
      expect(getConversation(tmp.db, other)?.priority).toBe('low');
    });

    it('a dry run writes nothing and answers as before', async () => {
      const { deps, tmp, id } = setup();
      await emergency(deps, id);
      const before = listEvents(tmp.db, id).length;
      expect(await runAction(deps, id, 'hand_off', { team: 'billing', summary: 'x' }, { ...assistant, dryRun: true })).toMatchObject({ ok: true, value: { handed_off: { team: 'billing' }, dry_run: true } });
      expect(await runAction(deps, id, 'set_priority', { priority: 'low' }, { ...assistant, dryRun: true })).toMatchObject({ ok: true, value: { priority: 'low', dry_run: true } });
      expect(listEvents(tmp.db, id).length).toBe(before);
    });

    it.each([
      ['a staff reply', (tmp: TmpDb, id: number, staff: number) => void recordOutbound(tmp.db, id, { body: 'reply', author: { kind: 'staff', id: staff }, delivery: 'sent' })],
      ['a resolution', (tmp: TmpDb, id: number, staff: number) => void updateConversation(tmp.db, id, { status: 'resolved' }, { kind: 'staff', id: staff })],
      [
        'a set promise',
        (tmp: TmpDb, id: number, staff: number) => setExplicitPromise(tmp.db, id, { kind: 'callback', due_at: new Date(now().getTime() + 3_600_000).toISOString() }, { kind: 'staff', id: staff }),
      ],
    ])('a staff reply, a resolution or a set promise ends the hold (%s)', async (_name, settle) => {
      const { deps, tmp, id } = setup();
      const staff = seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Tester' });
      await emergency(deps, id);
      settle(tmp, id, staff.id);
      await money(deps, id);
      expect(getConversation(tmp.db, id)?.priority).toBe('normal');
      expect(teamKey(tmp, id)).toBe('billing');
      expect(lastNote(tmp, id)).toBe('Asked about a balance');
    });

    it('an urgent priority left from a resolved emergency holds nothing', async () => {
      const { deps, tmp, id } = setup();
      const staff = seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Tester' });
      await emergency(deps, id);
      updateConversation(tmp.db, id, { status: 'resolved' }, { kind: 'staff', id: staff.id });
      recordInbound(tmp.db, { channel: 'sms', address: '+16025550142', body: 'A question about my bill' });
      expect(getConversation(tmp.db, id)).toMatchObject({ status: 'open', priority: 'urgent' });
      await money(deps, id);
      expect(getConversation(tmp.db, id)?.priority).toBe('normal');
      expect(teamKey(tmp, id)).toBe('billing');
      expect(lastNote(tmp, id)).toBe('Asked about a balance');
    });

    it('with no emergency open, a later hand-off writes its own team and priority, lower or not', async () => {
      const { deps, tmp, id } = setup();
      await runAction(deps, id, 'hand_off', { team: 'front_office', summary: 'A complaint', priority: 'high' }, { ...assistant, via: 'card:complaint' });
      expect(getConversation(tmp.db, id)?.priority).toBe('high');
      await money(deps, id);
      expect(getConversation(tmp.db, id)?.priority).toBe('normal');
      expect(teamKey(tmp, id)).toBe('billing');
      expect(lastNote(tmp, id)).toBe('Asked about a balance');
    });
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
