import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { navRoleOf, type NavRole } from '../../app/nav';
import { Link, navigate } from '../../app/router';
import { useSession } from '../../app/session';
import { serverNow } from '../../lib/clock';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Notice, Spinner } from '../../ui';
import { AssistantTabs } from '../assistant/AssistantTabs';
import { fetchDocs } from './api';
import { DocEditor } from './DocEditor';
import { lastReadLabel, SOURCE_LABELS, sourceLine, statusOf } from './model';
import { PastChats } from './PastChats';
import { TryLookup } from './TryLookup';
import './knowledge.css';

export const NO_DOCS = 'No documents yet. Add your parking, policies and after-care instructions so the assistant can answer from them.';

function useRole(): NavRole {
  const { me } = useSession();
  return me ? navRoleOf(me.user) : 'staff';
}

function Header({ role, title, lead, action }: { role: NavRole; title: ReactNode; lead: string; action?: ReactNode }) {
  return (
    <header className="kn-head">
      <div className="kn-head__text">
        <p className="kn-eyebrow">AI assistant · Knowledge</p>
        <h1 className="kn-heading">{title}</h1>
        <p className="kn-lead">{lead}</p>
      </div>
      <div className="kn-head__side">
        <AssistantTabs role={role} />
        {action}
      </div>
    </header>
  );
}

/**
 * Practice knowledge (FD-39, design 20): the documents the assistant answers from, their status and when each was last
 * read, and a box to try a question. Admins add and edit; everyone reads.
 */
export function KnowledgePage() {
  const role = useRole();
  const docs = usePolling(fetchDocs, [], 30_000);
  const list = docs.data?.docs ?? [];
  const now = serverNow();

  return (
    <div className="kn">
      <Header
        role={role}
        title={
          <>
            Practice <span className="kn-heading__accent">knowledge</span>
          </>
        }
        lead="One topic per document. The assistant looks up the best passages when a patient asks, and the trace shows which document each answer came from."
        action={
          role === 'admin' && (
            <Button onClick={() => navigate('/assistant/knowledge/new')}>
              <Plus size={15} aria-hidden />
              Add document
            </Button>
          )
        }
      />

      {docs.error && <Notice tone="error">{docs.error}</Notice>}
      {!docs.data && !docs.error && <Spinner />}
      {docs.data && list.length === 0 && <Empty>{NO_DOCS}</Empty>}

      {list.length > 0 && (
        <div className="kn-table card">
          <table>
            <thead>
              <tr>
                <th scope="col">Document</th>
                <th scope="col">Source</th>
                <th scope="col">Last read</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.map((d) => {
                const status = statusOf(d);
                const to = `/assistant/knowledge/${d.id}`;
                return (
                  <tr key={d.id} onClick={() => navigate(to)}>
                    <td>
                      <Link to={to} className="kn-doc__title" dir="auto" onClick={(e) => e.stopPropagation()}>
                        {d.title}
                      </Link>
                      <span className="kn-doc__sub" dir="auto">
                        {sourceLine(d)}
                      </span>
                    </td>
                    <td>{SOURCE_LABELS[d.source]}</td>
                    <td>{lastReadLabel(d.read_at, now, d.status)}</td>
                    <td>
                      <span className={`kn-dot kn-dot--${status.tone}`}>{status.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ul className="kn-cards">
            {list.map((d) => {
              const status = statusOf(d);
              return (
                <li key={d.id}>
                  <Link to={`/assistant/knowledge/${d.id}`} className="kn-card">
                    <span className="kn-doc__title" dir="auto">
                      {d.title}
                    </span>
                    <span className="kn-doc__sub" dir="auto">
                      {sourceLine(d)}
                    </span>
                    <span className={`kn-dot kn-dot--${status.tone}`}>{status.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <TryLookup />
      {role === 'admin' && <PastChats />}
    </div>
  );
}

/** One document's editor under the page's header: `id` is a document id, or "new". */
export function KnowledgeDocPage({ id }: { id: string }) {
  const role = useRole();
  const isNew = id === 'new';
  return (
    <div className="kn">
      <Header
        role={role}
        title={isNew ? 'New document' : role === 'admin' ? 'Edit document' : 'Document'}
        lead="Paste text, upload a .txt or .md file, or paste the text of a PDF. One topic per document; a line starting with # starts a new passage."
      />
      <DocEditor key={id} id={id} admin={role === 'admin'} />
    </div>
  );
}
