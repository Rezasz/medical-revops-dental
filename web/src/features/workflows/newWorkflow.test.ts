import { describe, expect, it } from 'vitest';
import { RECALL_AUDIENCE, RECALL_SUMMARY } from './fixtures';
import { archiveSentence, audienceOptions, canArchive, copyOptions, createBody, createIssueText, nameOk, NAME_MAX, settingsPath } from './newWorkflow';

describe('new workflow', () => {
  it('a copy lists the cadences only', () => {
    const list = [RECALL_SUMMARY, { ...RECALL_SUMMARY, key: 'triage_1', name: 'Hand-offs', pattern: 'exception' as const }, { ...RECALL_SUMMARY, key: 'balance_2', name: 'Balances' }];
    expect(copyOptions(list)).toEqual([{ value: 'recall', label: 'Recall' }, { value: 'balance_2', label: 'Balances' }]);
  });

  it('a blank one lists the audiences by label', () => {
    expect(audienceOptions([RECALL_AUDIENCE])).toEqual([{ value: 'recall_due', label: 'Recall due' }]);
  });

  it('the name is 1 to 80 characters once trimmed', () => {
    expect(nameOk('')).toBe(false);
    expect(nameOk('   ')).toBe(false);
    expect(nameOk(' A ')).toBe(true);
    expect(nameOk('a'.repeat(NAME_MAX))).toBe(true);
    expect(nameOk('a'.repeat(NAME_MAX + 1))).toBe(false);
  });

  it('a copy posts the source key; a blank one posts null and its audience; the name is trimmed', () => {
    expect(createBody(' Spring recall ', { kind: 'copy', key: 'recall' })).toEqual({ name: 'Spring recall', from: 'recall' });
    expect(createBody('Spring', { kind: 'blank', audience: 'recall_due' })).toEqual({ name: 'Spring', from: null, audience_key: 'recall_due' });
  });

  it('a name with a long run of digits is refused in words; anything else is the general line', () => {
    expect(createIssueText([{ path: 'name', code: 'digit_run' }])).toBe("A name can't hold a phone number or any long run of digits.");
    expect(createIssueText([])).toBe('Check the name and what the workflow starts from.');
  });

  it('opens at the Settings tab of the key the server returned, encoded', () => {
    expect(settingsPath('recall_2')).toBe('/workflows/recall_2?tab=settings');
    expect(settingsPath('a b')).toBe('/workflows/a%20b?tab=settings');
  });
});

describe('archive', () => {
  it('only an admin, only a workflow that is off and not seeded', () => {
    expect(canArchive(true, { seeded: false, status: 'off' })).toBe(true);
    expect(canArchive(false, { seeded: false, status: 'off' })).toBe(false);
    expect(canArchive(true, { seeded: true, status: 'off' })).toBe(false);
    expect(canArchive(true, { seeded: false, status: 'on' })).toBe(false);
  });

  it("says what it does, with the workflow's name", () => {
    expect(archiveSentence('Spring recall')).toBe('Archive Spring recall? It disappears from the list. Patients in it stop where they are.');
  });
});
