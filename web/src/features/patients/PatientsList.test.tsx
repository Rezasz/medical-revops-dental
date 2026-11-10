import type { PatientListItem } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PatientsList, type PatientList } from './PatientsList';

const item: PatientListItem = {
  id: 'p-1',
  first_name: 'Test',
  last_name: 'Person',
  phone: '+14805550182',
  email: null,
  labels: [],
  recall: null,
  next_visit: null,
};

const list = (over: Partial<PatientList>): PatientList => ({
  items: [],
  counts: null,
  loading: false,
  loadingMore: false,
  hasMore: false,
  error: null,
  showMore: () => {},
  reload: () => {},
  ...over,
});

const render = (l: PatientList) => renderToStaticMarkup(<PatientsList list={l} split={false} selectedId={null} filtered={false} onOpen={() => {}} onClear={() => {}} />);

describe('a failed load', () => {
  it('gives a Notice with Retry whether or not rows are already showing', () => {
    const error = 'The list could not be loaded (pms unavailable).';
    const empty = render(list({ error }));
    expect(empty).toContain(error);
    expect(empty).toContain('Retry');

    // A new search or chip failed while the previous rows are still on screen.
    const withRows = render(list({ error, items: [item] }));
    expect(withRows).toContain('Person');
    expect(withRows).toContain(error);
    expect(withRows).toContain('Retry');

    // No failure, no Retry.
    expect(render(list({ items: [item] }))).not.toContain('Retry');
  });
});
