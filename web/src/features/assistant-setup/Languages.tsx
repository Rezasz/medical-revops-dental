import type { AssistantSettings } from '@contracts';
import { Tag } from '../../ui';
import { SetupSection } from './PersonaForm';

const NAMES: Record<string, string> = { en: 'English', es: 'Spanish' };

/** The languages the assistant answers in, read-only until FD-43's language gate replaces this section. */
export function Languages({ settings }: { settings: AssistantSettings }) {
  return (
    <SetupSection id="languages" step="03" title="Languages" sub="The languages the assistant answers in.">
      <ul className="su-langs" aria-label="Languages on">
        {settings.languages.map((l) => (
          <li key={l}>
            <Tag tone="teal">{NAMES[l] ?? l}</Tag>
          </li>
        ))}
      </ul>
      <p className="su-note">Changing languages comes with the language gate.</p>
    </SetupSection>
  );
}
