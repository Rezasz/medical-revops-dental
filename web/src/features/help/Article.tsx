import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { ADMIN_ROUTES, STAFF_ROUTES } from '../../app/routes';
import { sessionView, useSession } from '../../app/session';
import { fixLink } from '../assistant-setup/model';
import { fetchChecklist } from '../setup/api';
import { ARTICLE_GROUPS, ARTICLES, type HelpArticle } from './articles';
import { Markdown } from './markdown';
import './help.css';

/** The article's first setup item, with its fix link: admins only, since the checklist is. A failed read hides it. */
function useRelated(article: HelpArticle | undefined, admin: boolean): { label: string; path: string } | null {
  const [related, setRelated] = useState<{ label: string; path: string } | null>(null);
  const itemId = article?.items[0];
  useEffect(() => {
    setRelated(null);
    if (!admin || !itemId) return;
    let live = true;
    fetchChecklist().then(
      (checklist) => {
        const item = checklist.steps.flatMap((s) => s.items).find((i) => i.id === itemId);
        // Read at render, never at load: `routes.tsx` imports this page.
        const fix = item ? fixLink(item, ADMIN_ROUTES.map((r) => r.pattern)) : null;
        if (live && item && fix) setRelated({ label: item.label, path: fix.path });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [admin, itemId]);
  return related;
}

/** One article as a page (plan FD-82): its group, title and body, and for admins the setup item it belongs to. */
export function HelpArticlePage({ slug }: { slug: string }) {
  const { me } = useSession();
  const admin = me !== null && sessionView(me).role === 'admin';
  const article = ARTICLES.find((a) => a.slug === slug);
  const related = useRelated(article, admin);
  if (!article) {
    return (
      <div className="help help--article">
        <h1 className="help-heading">That article isn't here</h1>
        <p className="help-lead">
          <Link to="/help">Back to Help</Link>
        </p>
      </div>
    );
  }
  const patterns = (admin ? ADMIN_ROUTES : STAFF_ROUTES).map((r) => r.pattern);
  const group = ARTICLE_GROUPS.find((g) => g.id === article.group);
  return (
    <article className="help help--article">
      <header className="help-head">
        <p className="help-eyebrow">{(group?.title ?? '').toUpperCase()}</p>
        <h1 className="help-heading">{article.title}</h1>
      </header>
      <div className="card help-article">
        <Markdown src={article.body} patterns={patterns} />
      </div>
      {related && (
        <p className="help-related">
          Related: <Link to={related.path}>{related.label}</Link>
        </p>
      )}
      <p className="help-related">
        <Link to="/help">All help articles</Link>
      </p>
    </article>
  );
}
