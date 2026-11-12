import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OpsDetails } from '../inbox/OpsDetails';

const item = (ops_type: string | null) => ({ id: 7, ops_type, title: 'Doohickey is crooked · visit Thu 8:00 AM', team: { name: 'Ops' }, payload: { Note: 'from the payload' } });
const draw = (ops_type: string | null): string => renderToStaticMarkup(<OpsDetails item={item(ops_type)} createdAt="2026-11-12T10:00:00.000Z" />);

describe('OpsDetails and exception items', () => {
  it('an operations type that starts exc_ draws the exception card in place of the details rows, under the same header rows', () => {
    const html = draw('exc_frobnicate');
    expect(html).toContain('ex-card');
    // The header rows stay.
    expect(html).toContain('Doohickey is crooked · visit Thu 8:00 AM');
    expect(html).toContain('Operations · Ops');
    expect(html).toContain('Created');
    // The payload's rows do not.
    expect(html).not.toContain('from the payload');
    expect(html).not.toContain('>Details<');
  });

  it.each([null, 'manual', 'exception', 'xexc_a'])('an operations type of %s keeps the details rows and draws no card', (type) => {
    const html = draw(type);
    expect(html).not.toContain('ex-card');
    expect(html).toContain('from the payload');
    expect(html).toContain('>Details<');
  });
});
