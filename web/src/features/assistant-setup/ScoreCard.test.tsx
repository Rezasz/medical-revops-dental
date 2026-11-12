import type { SetupCheckView, SetupScore } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ScoreCard } from './ScoreCard';

const check = (over: Partial<SetupCheckView>): SetupCheckView => ({
  id: 'scenarios',
  label: 'Scenarios on',
  done: false,
  detail: '2 auto · 0 draft · 0 human',
  weight: 10,
  fix: { path: '/assistant/scenarios', label: 'Assistant → Scenarios' },
  ...over,
});
const noop = () => {};
const render = (score: SetupScore | null, patterns: string[], error: string | null = null): string =>
  renderToStaticMarkup(<ScoreCard score={score} patterns={patterns} onGo={noop} error={error} />);

const SCORE: SetupScore = {
  score: 85,
  max: 100,
  checks: [
    check({}),
    check({ id: 'teams', label: 'A team for every handoff', detail: 'No team: billing', fix: { path: '/settings/inbox#teams', label: 'Settings → Teams' } }),
    check({ id: 'dentrix', label: 'Dentrix connected', detail: 'Not connected', fix: null }),
    check({ id: 'persona', label: 'Name and job', done: true, detail: 'Name and job set', fix: { path: '/assistant/setup#who', label: 'Setup → Who it is' } }),
  ],
};

describe('the score card', () => {
  it('lists what is missing with a fix link only where the build has the route, and folds what is done', () => {
    const html = render(SCORE, ['/assistant/scenarios', '/assistant/setup']);
    expect(html).toContain('What&rsquo;s missing'.replace('&rsquo;', '’'));
    expect(html).toContain('Scenarios on');
    expect(html).toContain('2 auto · 0 draft · 0 human');
    // Scenarios has its route: a link. Teams does not (a staff build): the row stays, with no link. Dentrix has none to give.
    expect(html).toContain('href="/assistant/scenarios"');
    expect(html).toContain('Assistant → Scenarios');
    expect(html).toContain('A team for every handoff');
    expect(html).not.toContain('/settings/inbox');
    expect(html).not.toContain('Settings → Teams');
    expect(html).toContain('Dentrix connected');
    expect((html.match(/class="su-fix"/g) ?? []).length).toBe(1);
    // One check is done: folded under "1 done", and it carries no link.
    expect(html).toContain('<summary>1 done</summary>');
    expect(html).not.toContain('Setup → Who it is');
    // The score, its bar and its tone: 85 is success.
    expect(html).toContain('aria-valuenow="85"');
    expect(html).toContain('su-tone--success');
    expect(html).toContain('su-bar__fill--success');
  });

  it('colours the bar by the score: 79 warns, 49 is in danger', () => {
    expect(render({ ...SCORE, score: 79 }, [])).toContain('su-bar__fill--warning');
    expect(render({ ...SCORE, score: 80 }, [])).toContain('su-bar__fill--success');
    expect(render({ ...SCORE, score: 49 }, [])).toContain('su-bar__fill--danger');
  });

  it('says nothing is missing when every check is done, and shows a load failure instead of a score', () => {
    const all: SetupScore = { score: 100, max: 100, checks: SCORE.checks.map((c) => ({ ...c, done: true })) };
    const html = render(all, ['/assistant/scenarios']);
    expect(html).toContain('Nothing missing.');
    expect(html).toContain('<summary>4 done</summary>');
    expect(render(null, [], 'boom')).toContain('The setup score could not load: boom');
  });
});
