import { useEffect, useState, type ReactNode } from 'react';
import { Select } from '../../ui';
import { CallbackHoursSection } from './CallbackHours';
import { LabelsSection } from './Labels';
import { MacrosSection } from './Macros';
import { PromisesSection } from './Promises';
import { TeamsSection } from './Teams';
import { WhoHandlesWhat } from './WhoHandlesWhat';
import './inbox-settings.css';

const SECTIONS = [
  { id: 'teams', label: 'Teams' },
  { id: 'who-handles-what', label: 'Who handles what' },
  { id: 'reply-time-promises', label: 'Reply-time promises' },
  { id: 'callback-hours', label: 'Callback hours' },
  { id: 'labels', label: 'Labels' },
  { id: 'macros', label: 'Macros' },
] as const;

type SectionId = (typeof SECTIONS)[number]['id'];

const goTo = (id: SectionId): void => {
  document.getElementById(id)?.scrollIntoView({ block: 'start' });
  try {
    window.history.replaceState(null, '', `#${id}`);
  } catch {
    // The jump still happened.
  }
};

function Section({ id, title, children }: { id: SectionId; title: string; children: ReactNode }) {
  return (
    <section id={id} className="is-section" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="is-section__title">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Settings → Inbox settings (admin): teams, who handles what, reply-time promises, callback hours, labels and macros. */
export function InboxSettingsPage() {
  // Changes when a team is added, renamed, removed or given members: the board and the callback weeks read teams.
  const [teamsVersion, setTeamsVersion] = useState(0);
  const [current, setCurrent] = useState<SectionId>('teams');
  // Arriving with #callback-hours or #reply-time-promises (a link from elsewhere) lands on that section. The sections are static, so it is on mount.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }, []);
  return (
    <div className="inbox-settings">
      <header className="is-head">
        <h1>Inbox settings</h1>
        <p className="muted">Who gets which conversations, how fast they promise to answer, and when they call patients back.</p>
      </header>
      <nav className="is-index" aria-label="Sections">
        <ul>
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} aria-current={current === s.id ? 'location' : undefined} onClick={() => setCurrent(s.id)}>
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="is-jump">
        <Select
          label="Jump to section"
          value={current}
          options={SECTIONS.map((s) => ({ value: s.id, label: s.label }))}
          onChange={(id) => {
            setCurrent(id);
            goTo(id);
          }}
        />
      </div>
      <div className="is-content">
        <Section id="teams" title="Teams">
          <TeamsSection onChanged={() => setTeamsVersion((n) => n + 1)} />
        </Section>
        <Section id="who-handles-what" title="Who handles what">
          <WhoHandlesWhat version={teamsVersion} />
        </Section>
        <Section id="reply-time-promises" title="Reply-time promises">
          <PromisesSection />
        </Section>
        <Section id="callback-hours" title="Callback hours">
          <CallbackHoursSection version={teamsVersion} />
        </Section>
        <Section id="labels" title="Labels">
          <LabelsSection />
        </Section>
        <Section id="macros" title="Macros">
          <MacrosSection />
        </Section>
      </div>
    </div>
  );
}
