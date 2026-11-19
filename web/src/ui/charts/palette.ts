/**
 * The chart series colours, in the order a chart uses them. Each is a token in styles.css (`--series-1` to `--series-6`),
 * so light and dark pick their own values; `palette.test.ts` holds the contrast and the spacing between neighbours.
 * `--series-1` starts from `--accent` and `--series-2` from `--accent-2`.
 */
export const SERIES: readonly string[] = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
];

/** The colour of the n-th series (from 0); past the sixth it starts over, which only a chart of 7+ series would reach. */
export function seriesColor(index: number): string {
  return SERIES[((index % SERIES.length) + SERIES.length) % SERIES.length]!;
}

/**
 * The opacity of an after-hours bar (`--series-2` over `--surface`), which `palette.test.ts` holds at 3:1 against the surface
 * in light and dark, and apart from `--series-1`. At 0.35 it was 1.6:1 and nearly gone in dark mode (FD-79's review, m3).
 * The Aegean palette's navy fades toward the blue of series 1 (0.5 L* apart at 0.8), so the bar is the series at full strength.
 */
export const AFTER_HOURS_OPACITY = 1;
