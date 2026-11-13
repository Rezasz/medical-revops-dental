import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../lib/api';
import { serverNow } from '../../lib/clock';
import { Button, Chip, Notice, Select, Sheet, Spinner } from '../../ui';
import { callsClient, failureCode, type CallbackRequest, type CallsClient } from './api';
import { callbackErrorText, whenText } from './model';

// Call back (plan FD-65): a task in a team's queue at a time staff pick. It is never an AI call and never a proposal.

export type CallBackTarget = { call_id: number } | { patient_id: string };

interface Team {
  key: string;
  name: string;
}
interface Slots {
  asap: string;
  slots: { at: string; label: string }[];
}

const FALLBACK_TEAM = 'front_office';
const TOAST_MS = 6000;

/** The team to start on: the one the call handed off to (the call names it), else Front Office, else the first. */
export function defaultTeam(teams: readonly Team[], handoffName: string | null): string {
  return (handoffName === null ? undefined : teams.find((t) => t.name === handoffName))?.key ?? teams.find((t) => t.key === FALLBACK_TEAM)?.key ?? teams[0]?.key ?? FALLBACK_TEAM;
}

/** Teams, read once per dialog. A failure leaves the list empty and the dialog says so. */
function useTeams(): Team[] | null | 'error' {
  const [teams, setTeams] = useState<Team[] | null | 'error'>(null);
  useEffect(() => {
    let alive = true;
    api('GET /api/teams').then(
      (r) => alive && setTeams(r.teams.map((t) => ({ key: t.key, name: t.name }))),
      () => alive && setTeams('error'),
    );
    return () => {
      alive = false;
    };
  }, []);
  return teams;
}

/** "Call back booked · Billing · today at 2:15 PM", above the open sheets and gone after six seconds. */
export function BookedToast({ children, onClose }: { children: string; onClose: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const t = setTimeout(() => close.current(), TOAST_MS);
    return () => clearTimeout(t);
  }, []);
  return createPortal(
    <div className="toast calls-toast" role="status">
      <Check size={16} aria-hidden />
      <span>{children}</span>
    </div>,
    document.body,
  );
}

function Form({ target, handoffTeam, client, onClose, onBooked }: { target: CallBackTarget; handoffTeam: string | null; client: CallsClient; onClose: () => void; onBooked: (text: string) => void }) {
  const teams = useTeams();
  const [team, setTeam] = useState<string | null>(null);
  const [slots, setSlots] = useState<Slots | null>(null);
  const [at, setAt] = useState<string>('asap');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (Array.isArray(teams) && team === null) setTeam(defaultTeam(teams, handoffTeam));
  }, [teams, team, handoffTeam]);

  useEffect(() => {
    if (team === null) return;
    let alive = true;
    setSlots(null);
    setAt('asap');
    client.slots(team).then(
      (s) => alive && setSlots(s),
      (err: unknown) => alive && setError(callbackErrorText(failureCode(err))),
    );
    return () => {
      alive = false;
    };
  }, [team, client]);

  const book = async (): Promise<void> => {
    if (team === null) return;
    setBusy(true);
    setError(null);
    try {
      const made = await client.callback({ ...target, team_key: team, at } as CallbackRequest);
      const name = Array.isArray(teams) ? (teams.find((t) => t.key === made.team_key)?.name ?? made.team_key) : made.team_key;
      onBooked(`Call back booked · ${name} · ${whenText(made.at, serverNow())}`);
      onClose();
    } catch (err) {
      setError(callbackErrorText(failureCode(err)));
    } finally {
      setBusy(false);
    }
  };

  if (teams === null) return <Spinner />;
  if (teams === 'error') return <Notice tone="error">Teams could not load. Close this and try again.</Notice>;
  return (
    <div className="calls-cb">
      <Select label="Team" value={team ?? ''} onChange={setTeam} options={teams.map((t) => ({ value: t.key, label: t.name }))} />
      <div className="calls-cb__when" role="group" aria-label="When">
        <span className="field__label">When</span>
        {slots === null ? (
          <Spinner />
        ) : (
          <div className="chips-row calls-cb__chips">
            <Chip selected={at === 'asap'} onClick={() => setAt('asap')}>
              As soon as possible · {whenText(slots.asap, serverNow())}
            </Chip>
            {slots.slots.map((s) => (
              <Chip key={s.at} selected={at === s.at} onClick={() => setAt(s.at)}>
                {s.label}
              </Chip>
            ))}
          </div>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="btn-row sheet__actions">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button busy={busy} disabled={team === null || slots === null} onClick={() => void book()}>
          Book call back
        </Button>
      </div>
    </div>
  );
}

/** The dialog (a sheet below 1100 px): the team, "As soon as possible" or one of three open times, and Book call back. */
export function CallBackDialog({ target, handoffTeam = null, client = callsClient, onClose, onBooked }: { target: CallBackTarget; handoffTeam?: string | null; client?: CallsClient; onClose: () => void; onBooked: (text: string) => void }) {
  return (
    <Sheet open title="Call back" onClose={onClose}>
      <Form target={target} handoffTeam={handoffTeam} client={client} onClose={onClose} onBooked={onBooked} />
    </Sheet>
  );
}
