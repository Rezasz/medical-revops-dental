import { describe, expect, it } from 'vitest';
import { boxHeight, CHIP_GAP, CHIP_H, chipArea, chipLayout, chipsHeight, chipWidth, eventChipsTop, type FlowChip } from './flow';

const chip = (text: string, tone: FlowChip['tone'] = 'muted'): FlowChip => ({ text, tone });

describe('chip layout', () => {
  it('a chip is as wide as its text plus padding, and chips sit left to right with a gap', () => {
    expect(chipWidth('4 sent')).toBeGreaterThan(chipWidth('4'));
    const row = chipLayout([chip('3 waiting'), chip('1 due today')], 400);
    expect(row.map((c) => c.row)).toEqual([0, 0]);
    expect(row[0]?.x).toBe(0);
    expect(row[1]?.x).toBe((row[0]?.w ?? 0) + CHIP_GAP);
  });

  it('chips wrap to a new row when the next would run past the width, and the height follows the rows', () => {
    const chips = [chip('12 due today'), chip('212 sent'), chip('38 replied')];
    const narrow = chipLayout(chips, chipWidth('12 due today') + 4);
    expect(narrow.map((c) => c.row)).toEqual([0, 1, 2]);
    expect(narrow.every((c) => c.x === 0)).toBe(true);
    expect(chipsHeight(chips, chipWidth('12 due today') + 4)).toBe(3 * CHIP_H + 2 * CHIP_GAP);
    expect(chipsHeight(chips, 600)).toBe(CHIP_H);
  });

  it('no chips take no height', () => {
    expect(chipsHeight(undefined, 300)).toBe(0);
    expect(chipsHeight([], 300)).toBe(0);
    expect(chipLayout([], 300)).toEqual([]);
  });
});

describe('box height', () => {
  it('a box with no chips is the height every plain box has; chips add their own strip', () => {
    expect(boxHeight(2, undefined, 290)).toBe(46);
    expect(boxHeight(2, [], 290)).toBe(46);
    expect(chipArea(undefined, 290)).toBe(0);
    expect(chipArea([chip('1 sent')], 290)).toBe(CHIP_H + 8);
    expect(boxHeight(2, [chip('1 sent')], 290)).toBe(46 + CHIP_H + 8);
    // Three lines of text outgrow the minimum; a smaller minimum gives a row.
    expect(boxHeight(3, undefined, 290)).toBe(50);
    expect(boxHeight(1, undefined, 140, 26)).toBe(26);
  });

  it('a start event puts its chips under its last line', () => {
    expect(eventChipsTop(30, 1)).toBe(41);
    expect(eventChipsTop(30, 3)).toBe(63);
  });
});
