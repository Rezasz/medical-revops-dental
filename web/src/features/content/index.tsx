import { Link2, Sparkles } from 'lucide-react';
import { navRoleOf } from '../../app/nav';
import { navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { Button, Segmented } from '../../ui';
import { contentQuery, contentSearch, sortTabs } from './model';
import { CONTENT_TABS } from './tabs';
import './content.css';

/**
 * The Content page (plan FD-75, spec §6.9 Content): the header with **Generate content**, then the tab the URL names
 * (`/content/:tab`, the first tab at `/content`), from CONTENT_TABS sorted by `order` for the viewer's role. An unknown
 * tab shows the first. **Connect accounts** shows once FD-77's `accounts` tab exists.
 */
export function ContentPage({ tab }: { tab?: string }) {
  const { me } = useSession();
  const tabs = sortTabs(CONTENT_TABS, me === null ? 'staff' : navRoleOf(me.user));
  const active = tabs.find((t) => t.key === tab) ?? tabs[0];
  const first = tabs[0]?.key;
  const accounts = tabs.find((t) => t.key === 'accounts');
  const query = contentQuery(useSearch());
  const Tab = active?.element;

  // Generate lives on the first tab, the library: from another tab it opens there, keeping the filters it had.
  const generate = (): void => {
    const onLibrary = active?.key === first;
    navigate(`/content${contentSearch({ ...(onLibrary ? query : { type: null, status: null }), item: null, generate: { type: 'social_post', tags: [] } })}`, { keepScroll: onLibrary });
  };

  return (
    <div className="ct-page">
      <header className="ct-head">
        <div className="ct-head__text">
          <p className="ct-eyebrow">Content</p>
          <h1 className="ct-title">
            Your practice, on <span className="ct-title__grad">every channel.</span>
          </h1>
        </div>
        <div className="ct-head__actions">
          {accounts && (
            <Button variant="secondary" onClick={() => navigate(`/content/${accounts.key}`)}>
              <Link2 size={16} aria-hidden /> Connect accounts
            </Button>
          )}
          <Button onClick={generate}>
            <Sparkles size={16} aria-hidden /> Generate content
          </Button>
        </div>
      </header>
      {tabs.length > 1 && active && (
        <Segmented label="Content" value={active.key} onChange={(k) => navigate(k === first ? '/content' : `/content/${k}`)} options={tabs.map((t) => ({ value: t.key, label: t.label }))} />
      )}
      {Tab && <Tab />}
    </div>
  );
}
