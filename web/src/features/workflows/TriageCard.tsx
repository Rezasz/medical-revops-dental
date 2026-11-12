import { Link } from '../../app/router';
import { Card } from '../../ui';
import { triageSummary, WORDS } from './model';

/** Inbound triage (read-only): the scenarios run what comes in by text, chat, email and lead form. */
export function TriageCard({ scenarios }: { scenarios: { policy: 'auto' | 'draft' | 'human'; enabled: boolean }[] | null }) {
  return (
    <Card className="wf-triage">
      <h3 className="wf-triage__lead">{WORDS.triageLead}</h3>
      {scenarios !== null && <p className="wf-triage__line">{triageSummary(scenarios)}</p>}
      <Link to="/assistant/scenarios" className="btn btn--secondary btn--small wf-triage__open">
        {WORDS.openScenarios}
      </Link>
    </Card>
  );
}
