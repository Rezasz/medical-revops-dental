// @vitest-environment jsdom
// Sparkline's three edge cases (FD-79's Part 2, PM consult 59): nothing to draw, one value, and a series that never moves.
// Its geometry is a 100 x 28 viewBox with 2 of padding. The end dot is a zero-length path with round caps, not a circle:
// the SVG stretches (preserveAspectRatio="none"), and a circle would be drawn as an oval at any other aspect ratio.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SERIES } from './palette';
import { Sparkline } from './Sparkline';

afterEach(cleanup);

describe('Sparkline', () => {
  it('no values draw no line, and one value draws a dot', () => {
    const { container, rerender } = render(<Sparkline values={[]} label="No weeks yet" />);
    expect(container.querySelector('polyline')).toBeNull();
    expect(container.querySelector('.sparkline__end')).toBeNull();

    // one value: no line, one dot, in the middle of the width and of the height
    rerender(<Sparkline values={[7]} label="One week" />);
    expect(container.querySelector('polyline')).toBeNull();
    const dots = container.querySelectorAll('.sparkline__end');
    expect(dots).toHaveLength(1);
    expect(dots[0]!.tagName.toLowerCase()).toBe('path');
    expect(dots[0]!.getAttribute('d')).toBe('M50 14h0');
    // round caps on a zero-length path draw the dot, and a non-scaling stroke keeps it round whatever the SVG's size
    expect(dots[0]!.getAttribute('stroke-linecap')).toBe('round');
    expect(dots[0]!.getAttribute('stroke-width')).toBe('4.8');
    expect(dots[0]!.getAttribute('vector-effect')).toBe('non-scaling-stroke');
    expect(dots[0]!.getAttribute('stroke')).toBe(SERIES[0]);
    expect(container.querySelector('circle')).toBeNull();

    // two values: the line, and the dot at its end
    rerender(<Sparkline values={[1, 3]} label="Two weeks" />);
    expect(container.querySelector('polyline')!.getAttribute('points')).toBe('2.0,26.0 98.0,2.0');
    expect(container.querySelector('.sparkline__end')!.getAttribute('d')).toBe('M98 2h0');
  });

  it('a flat series sits at mid height', () => {
    const { container } = render(<Sparkline values={[5, 5, 5]} label="Flat" />);
    // three points, evenly spread from x 2 to x 98, all at y 14 (half of 28)
    expect(container.querySelector('polyline')!.getAttribute('points')).toBe('2.0,14.0 50.0,14.0 98.0,14.0');
    expect(container.querySelector('.sparkline__end')!.getAttribute('d')).toBe('M98 14h0');
  });

  it('label is the accessible name', () => {
    render(<Sparkline values={[1, 2, 3]} label="Resolved by the assistant, last 13 weeks" />);
    const svg = screen.getByRole('img', { name: 'Resolved by the assistant, last 13 weeks' });
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg.getAttribute('aria-label')).toBe('Resolved by the assistant, last 13 weeks');
  });
});
