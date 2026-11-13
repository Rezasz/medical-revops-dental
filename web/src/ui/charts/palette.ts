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
