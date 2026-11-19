// @vitest-environment jsdom
// FD-168: an admin rewords a card's rule (and resets it) and keeps cards of the practice's own; staff only read them.
import type { CustomGuardrailView, GuardrailCardView } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardGrid } from './CardGrid';
import { CustomCards } from './CustomCards';
import { textProblem } from './model';

afterEach(cleanup);

const MONEY: GuardrailCardView = {
  id: 'money',
  title: 'Money',
  rule: 'Never give a price.',
  default_rule: 'Never give a price.',
  edited: false,
  rewordable: true,
  team: { key: 'billing', name: 'Billing' },
  team_key: 'billing',
  priority: 'normal',
  message: null,
  always_on: true,
  on: true,
  pauses_assistant: false,
  this_week: 0,
};
const TEAMS = [
  { key: 'front_office', name: 'Front Office' },
  { key: 'billing', name: 'Billing' },
];
const PETS: CustomGuardrailView = { id: 'custom_1', title: 'Pets', rule: 'Say we treat people only.', team: null, team_key: null };

function grid(card: GuardrailCardView, admin: boolean, onSaveRule = vi.fn(async () => {}), onResetRule = vi.fn(async () => {})) {
  render(<CardGrid cards={[card]} admin={admin} busy={null} onSwitch={() => {}} onSaveRule={onSaveRule} onResetRule={onResetRule} />);
  return { onSaveRule, onResetRule };
}

describe('a card rule', () => {
  it('an admin rewords it as one line and saves the trimmed text; the editor closes', async () => {
    const { onSaveRule } = grid(MONEY, true);
    expect(screen.queryByText('Reworded')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit the Money rule' }));
    const box = screen.getByRole('textbox', { name: 'Money rule' });
    expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.change(box, { target: { value: '  Never quote a price,\nand send money questions to Billing.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaveRule).toHaveBeenCalledWith('money', 'Never quote a price, and send money questions to Billing.'));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  it('a reworded rule is marked and offers Reset to default', async () => {
    const { onResetRule } = grid({ ...MONEY, rule: 'Never quote prices.', edited: true }, true);
    expect(screen.getByText('Reworded')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit the Money rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await waitFor(() => expect(onResetRule).toHaveBeenCalledWith('money'));
  });

  it('a refused save keeps the editor open and says why', async () => {
    grid(MONEY, true, vi.fn(async () => Promise.reject(new Error('offline'))));
    fireEvent.click(screen.getByRole('button', { name: 'Edit the Money rule' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Money rule' }), { target: { value: 'Never quote prices.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/^Not saved:/);
    expect(screen.getByRole('textbox', { name: 'Money rule' })).toBeTruthy();
  });

  it('a card with fixed wording offers an admin no Edit, and says why', () => {
    grid({ ...MONEY, rewordable: false }, true);
    expect(screen.queryByRole('button', { name: 'Edit the Money rule' })).toBeNull();
    expect(screen.getByText('Fixed wording')).toBeTruthy();
  });

  it('staff see the rule and no Edit', () => {
    grid({ ...MONEY, edited: true }, false);
    expect(screen.getByText('Never give a price.')).toBeTruthy();
    expect(screen.getByText('Reworded')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
  });
});

describe('your own rules', () => {
  const own = (custom: CustomGuardrailView[], admin: boolean) => {
    const handlers = { onAdd: vi.fn(async () => {}), onSave: vi.fn(async () => {}), onDelete: vi.fn(async () => {}) };
    render(<CustomCards custom={custom} teams={TEAMS} max={20} admin={admin} {...handlers} />);
    return handlers;
  };

  it('an admin adds one with a team to hand off to', async () => {
    const { onAdd } = own([], true);
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: ' Pets ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Rule' }), { target: { value: 'Say we treat people only.' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'When it applies, hand off to' }), { target: { value: 'front_office' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith({ title: 'Pets', rule: 'Say we treat people only.', team_key: 'front_office' }));
  });

  it('an admin edits one to no team, and deletes it', async () => {
    const { onSave, onDelete } = own([{ ...PETS, team_key: 'front_office', team: TEAMS[0]! }], true);
    expect(screen.getByText('Hands off to Front Office')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Pets' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'When it applies, hand off to' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('custom_1', { title: 'Pets', rule: 'Say we treat people only.', team_key: null }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Pets' }));
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Pets' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('custom_1'));
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockRestore();
  });

  it('a card whose team is gone opens its editor at no team, so a title change saves', async () => {
    const { onSave } = own([{ ...PETS, team_key: 'gone_team', team: null }], true);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Pets' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Animals' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('custom_1', { title: 'Animals', rule: 'Say we treat people only.', team_key: null }));
  });

  it('a card whose team is gone says so; staff see cards with no controls', () => {
    own([{ ...PETS, team_key: 'gone_team', team: null }], false);
    const card = screen.getByText('Pets').closest('li')!;
    expect(within(card).getByText(/No “gone_team” team/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('textProblem', () => {
  it('refuses empty, multi-line and over-long text', () => {
    expect(textProblem('  ', 300)).toBe('Write something first.');
    expect(textProblem('a\nb', 300)).toBe('Keep it to one line.');
    expect(textProblem('a\u2028b', 300)).toBe('Keep it to one line.');
    expect(textProblem('x'.repeat(301), 300)).toBe('At most 300 characters; this is 301.');
    expect(textProblem(' fine ', 300)).toBeNull();
  });
});
