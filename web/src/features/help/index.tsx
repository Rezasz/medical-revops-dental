import type { HelpConfig } from '@contracts';
import { Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from '../../app/router';
import { ADMIN_ROUTES, STAFF_ROUTES } from '../../app/routes';
import { sessionView, useSession } from '../../app/session';
import { api } from '../../lib/api';
import { ARTICLE_GROUPS, ARTICLES, type HelpArticle } from './articles';
import { Markdown } from './markdown';
import { Recipe } from './Recipe';
import { searchArticles, type SearchResult } from './search';
import { SearchBox } from './SearchBox';
import './help.css';

const SUBJECT = 'Medical RevOps help';
const NO_SUPPORT = "Support isn't set up for this install.";
const NO_SIMULATOR = "The patient simulator isn't reachable from here — see the README.";

// The server validates both values; these checks keep a value that would reshape the link (a query, a fragment, a
// scheme) from ever becoming one.
const mailtoOf = (email: string | null): string | null =>
  email !== null && /^[^\s?&#<>"%,;]+@[^\s?&#<>"%,;]+$/.test(email) ? `mailto:${email}?subject=${encodeURIComponent(SUBJECT)}` : null;
const simulatorOf = (url: string | null): string | null => {
  if (url === null || !URL.canParse(url)) return null;
  const { protocol } = new URL(url);
  return protocol === 'https:' || protocol === 'http:' ? url : null;
};

/** The role's route patterns, read at render: `routes.tsx` imports this page, so the lists do not exist at load. */
function useRoutePatterns(): string[] {
  const { me } = useSession();
  return (me && sessionView(me).role === 'admin' ? ADMIN_ROUTES : STAFF_ROUTES).map((r) => r.pattern);
}

/** The two buttons' targets. While the read is out, both buttons wait; a failed read leaves both unset. */
function useHelpConfig(): HelpConfig | null {
  const [config, setConfig] = useState<HelpConfig | null>(null);
  useEffect(() => {
    let live = true;
    api('GET /api/help/config').then(
      (c) => live && setConfig(c),
      () => live && setConfig({ simulator_url: null, support_email: null }),
    );
    return () => {
      live = false;
    };
  }, []);
  return config;
}

/** One article as a disclosure row: the button opens it in place, under its title. */
function ArticleRow({ article, open, onToggle, patterns, snippet }: { article: HelpArticle; open: boolean; onToggle: () => void; patterns: string[]; snippet?: SearchResult['snippet'] }) {
  return (
    <li className="help-row">
      <button type="button" className="help-row__btn" aria-expanded={open} onClick={onToggle}>
        <span>{article.title}</span>
        {open ? <Minus size={14} aria-hidden /> : <Plus size={14} aria-hidden />}
      </button>
      {snippet && !open && (
        <p className="help-row__snippet">
          {snippet.before}
          {snippet.hit && <mark>{snippet.hit}</mark>}
          {snippet.after}
        </p>
      )}
      {open && (
        <div className="help-row__body">
          <Markdown src={article.body} patterns={patterns} />
          <Link className="help-row__page" to={`/help/${article.slug}`}>
            Open as a page
          </Link>
        </div>
      )}
    </li>
  );
}

function Banner() {
  const config = useHelpConfig();
  const mail = mailtoOf(config?.support_email ?? null);
  const sim = simulatorOf(config?.simulator_url ?? null);
  return (
    <section className="help-banner" aria-label="Still stuck?">
      <div className="help-banner__text">
        <h2>Still stuck?</h2>
        <p>Write to support, or try your assistant the way a patient would.</p>
      </div>
      <div className="help-banner__buttons">
        {mail ? (
          <a className="help-btn help-btn--solid" href={mail}>
            Contact support
          </a>
        ) : (
          <button type="button" className="help-btn help-btn--solid" disabled>
            Contact support
          </button>
        )}
        {sim ? (
          <a className="help-btn help-btn--outline" href={sim} target="_blank" rel="noopener noreferrer">
            Chat as a patient
          </a>
        ) : (
          <button type="button" className="help-btn help-btn--outline" disabled>
            Chat as a patient
          </button>
        )}
      </div>
      {config && !mail && <p className="help-banner__note">{NO_SUPPORT}</p>}
      {config && !sim && <p className="help-banner__note">{NO_SIMULATOR}</p>}
    </section>
  );
}

/** The help centre (spec §6.11, plan FD-82, design 24): the recipe, a search and six cards of articles. */
export function HelpPage() {
  const patterns = useRoutePatterns();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const results = useMemo(() => searchArticles(ARTICLES, q), [q]);
  const toggle = (slug: string) => setOpen((now) => (now === slug ? null : slug));
  const searching = q.trim() !== '';
  return (
    <div className="help">
      <header className="help-head">
        <p className="help-eyebrow">HELP CENTRE</p>
        <h1 className="help-heading">
          How <span className="help-heading__accent">do I…</span>
        </h1>
        <SearchBox value={q} onChange={setQ} />
      </header>
      <Recipe />
      {searching ? (
        results.length === 0 ? (
          <p className="help-none">{`No article mentions '${q.trim()}'. Try fewer words.`}</p>
        ) : (
          <ul className="card help-results" aria-label="Search results">
            {results.map(({ article, snippet }) => (
              <ArticleRow key={article.slug} article={article} open={open === article.slug} onToggle={() => toggle(article.slug)} patterns={patterns} snippet={snippet} />
            ))}
          </ul>
        )
      ) : (
        <div className="help-cards">
          {ARTICLE_GROUPS.map((group, i) => {
            const articles = ARTICLES.filter((a) => a.group === group.id);
            return (
              <section key={group.id} className="card help-card" aria-label={group.title}>
                <div className="help-card__top">
                  <span className="help-card__n">{String(i + 1).padStart(2, '0')}</span>
                  <span className="help-card__count">{articles.length === 1 ? '1 article' : `${articles.length} articles`}</span>
                </div>
                <h2 className="help-card__title">{group.title}</h2>
                <ul className="help-rows">
                  {articles.map((article) => (
                    <ArticleRow key={article.slug} article={article} open={open === article.slug} onToggle={() => toggle(article.slug)} patterns={patterns} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      <Banner />
    </div>
  );
}
