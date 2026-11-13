import { Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { TopbarExtra } from '../../app/Shell';
import { navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { DESK_SPLIT_QUERY, INBOX_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Chip, Toast } from '../../ui';
import { inboxReadOnly } from '../inbox/model';
import { PatientCallBack } from '../calls/PatientCalls';
import { StartConversation } from '../inbox/StartConversation';
import { AddPatient } from './AddPatient';
import { FILTER_CHIPS, addNoticeHome, queryFromSearch, searchFromQuery, startSearchPause, type PatientsQuery } from './model';
import { PatientPanel } from './PatientPanel';
import { PatientsList, usePatientList } from './PatientsList';
import './patients.css';

const SEARCH_PAUSE_MS = 250;
const TOAST_MS = 6000;

/** Search, filter chips, the list and the record panel. The query string holds the search, the chip and the open patient. */
export function PatientsRoute() {
  const query = queryFromSearch(useSearch());
  const split = useMediaQuery(DESK_SPLIT_QUERY);
  const list = usePatientList(query.q, query.filter);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // Message starts a conversation; the owner reads and never writes to a patient.
  const { me } = useSession();
  const canMessage = !(me && inboxReadOnly(me.user));
  // Below 768px each row also offers "Text".
  const phone = !useMediaQuery(INBOX_SPLIT_QUERY);

  // None of these moves the page: they change what this screen shows, not which screen it is.
  const go = (next: PatientsQuery, replace = false) => navigate(`/patients${searchFromQuery(next)}`, { replace, keepScroll: true });

  // The pause reads the query when it ends, not the one from the render that saw the typing.
  const latest = useRef(query);
  latest.current = query;

  // The box keeps its own text so typing is instant; the URL (and the request) follow after a pause, replacing the entry.
  const [text, setText] = useState(query.q);
  const sent = useRef(query.q);
  useEffect(() => {
    // The URL changed by itself (back, a shared link, "clear"): the box follows. Our own pushes are skipped.
    if (query.q === sent.current) return;
    sent.current = query.q;
    setText(query.q);
  }, [query.q]);
  useEffect(() => {
    if (text === query.q) return;
    return startSearchPause(
      text,
      () => latest.current,
      (next) => {
        sent.current = text;
        go(next, true);
      },
      SEARCH_PAUSE_MS,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const filtered = query.q.trim() !== '' || query.filter !== 'all';
  const open = (id: string) => go({ ...query, open: id });
  const close = () => {
    setToast(null);
    go({ ...query, open: null });
  };
  // Below 1100px the record is a sheet over everything, a toast included: the message goes inside it instead.
  const home = addNoticeHome(split, query.open);
  useEffect(() => {
    if (!toast || home !== 'sheet') return;
    const t = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [toast, home]);

  return (
    <div className="stack">
      <TopbarExtra>
        <div className="patients-bar">
          <div className="topbar-search">
            <Search size={16} aria-hidden />
            <input type="search" placeholder="Search name or phone" aria-label="Search patients by name or phone" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <Button aria-label="Add patient" onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden /> Add<span className="patients-bar__more"> patient</span>
          </Button>
        </div>
      </TopbarExtra>

      <div className="chips-row patients-chips" role="group" aria-label="Filters">
        {FILTER_CHIPS.map(({ filter, label }) => (
          <Chip key={filter} selected={query.filter === filter} onClick={() => go({ ...query, filter })}>
            {label}
            {list.counts && <span className="chip__count">{list.counts[filter]}</span>}
          </Chip>
        ))}
      </div>

      <div className={`patients-desk ${split && query.open ? 'patients-desk--open' : ''}`}>
        <PatientsList
          list={list}
          split={split}
          selectedId={query.open}
          filtered={filtered}
          onOpen={open}
          canText={phone && canMessage}
          onClear={() => {
            setText('');
            sent.current = '';
            go({ q: '', filter: 'all', open: query.open });
          }}
        />
        {query.open && (
          <PatientPanel
            key={query.open}
            id={query.open}
            onClose={close}
            onChanged={list.reload}
            notice={home === 'sheet' ? toast : null}
            actions={
              canMessage
                ? (record) => (
                    <>
                      <StartConversation patient={record.patient} />
                      <PatientCallBack patient={record.patient} />
                    </>
                  )
                : undefined
            }
          />
        )}
      </div>

      <AddPatient
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={({ patient, created }) => {
          setAdding(false);
          setToast(created ? 'Added to Dentrix.' : 'Already in Dentrix — opened their record.');
          go({ ...query, open: patient.patient.id });
          list.reload();
        }}
      />
      {toast && home === 'toast' && <Toast onClose={() => setToast(null)}>{toast}</Toast>}
    </div>
  );
}
