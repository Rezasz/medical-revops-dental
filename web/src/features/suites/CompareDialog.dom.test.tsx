// @vitest-environment jsdom
// FD-105: the dialog posts the two models the admin picked, refuses the same model on both sides before the server does,
// and shows a refusal in words by its code.
import type { CompareView, ModelOption, TestSuiteView } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompareDialog } from './CompareDialog';

const MODELS: ModelOption[] = [
  { provider: 'openai', model: 'model-one', label: 'OpenAI · model-one' },
  { provider: 'deepinfra', model: 'model-two', label: 'DeepInfra · model-two' },
  { provider: 'deepinfra', model: 'model-three', label: 'DeepInfra · model-three' },
];
const SUITE: TestSuiteView = { id: 4, name: 'Front desk basics', lang: null, case_ids: [1], latest_run: null };
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The models list answers GET; the compare route answers `post`. Returns the posts made. */
function stub(post: () => Response): { posts: { url: string; body: unknown }[] } {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return post();
      }
      return json(200, { models: MODELS });
    }),
  );
  return { posts };
}

describe('the compare dialog', () => {
  it('posts the two models picked, A and B, to the suite', async () => {
    const started = { id: 9 } as CompareView;
    const { posts } = stub(() => json(202, { comparison: started }));
    const onStarted = vi.fn();
    render(<CompareDialog suite={SUITE} onClose={() => {}} onStarted={onStarted} />);
    const pickB = await screen.findByLabelText('Model B');
    fireEvent.change(pickB, { target: { value: 'deepinfra:model-three' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run comparison' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(started));
    expect(posts).toEqual([
      { url: '/api/tests/suites/4/compare', body: { a: { provider: 'openai', model: 'model-one' }, b: { provider: 'deepinfra', model: 'model-three' } } },
    ]);
  });

  it('the same model on both sides is refused in words and not sent', async () => {
    const { posts } = stub(() => json(202, {}));
    render(<CompareDialog suite={SUITE} onClose={() => {}} onStarted={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Model B'), { target: { value: 'openai:model-one' } });
    expect(screen.getByText('Pick two different models.')).not.toBeNull();
    const run = screen.getByRole('button', { name: 'Run comparison' }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    fireEvent.click(run);
    expect(posts).toEqual([]);
  });

  it('a refusal shows its words by its code', async () => {
    stub(() => json(429, { error: 'too_many_runs' }));
    render(<CompareDialog suite={SUITE} onClose={() => {}} onStarted={() => {}} />);
    await screen.findByLabelText('Model B');
    fireEvent.click(screen.getByRole('button', { name: 'Run comparison' }));
    expect(await screen.findByText(/Too many runs this hour/)).not.toBeNull();
  });
});
