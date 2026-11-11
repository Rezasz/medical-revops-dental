import { Star } from 'lucide-react';
import { useState } from 'react';
import { Avatar, Button, Card, Empty, Field, Notice, Spinner, useAction } from '../../ui';
import { KEY_PATTERN, keyFromName } from './model';
import { addTeam, loadStaff, loadTeams, removeTeam, renameTeam, saveMembers, useLoad, writeErrorText, type StaffRow, type TeamView } from './api';

const staffName = (s: StaffRow): string => `${s.first_name} ${s.last_name}`.trim();

function AddTeam({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  // The key follows the name until the admin types one of their own.
  const [keyEdited, setKeyEdited] = useState(false);
  const add = useAction(async () => {
    try {
      await addTeam(key, name.trim());
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    setName('');
    setKey('');
    setKeyEdited(false);
    onAdded();
  });
  const keyOk = KEY_PATTERN.test(key);
  return (
    <Card title={<h3>Add team</h3>}>
      <div className="is-form">
        <Field
          label="Team name"
          value={name}
          maxLength={60}
          onChange={(v) => {
            setName(v);
            if (!keyEdited) setKey(keyFromName(v));
          }}
        />
        <Field
          label="Key"
          value={key}
          maxLength={32}
          autoComplete="off"
          hint="Scenarios and guardrails name a team by its key. 2 to 32 characters: lower-case letters, digits and _, starting with a letter."
          error={key !== '' && !keyOk ? 'Use 2 to 32 lower-case letters, digits or _, starting with a letter.' : null}
          onChange={(v) => {
            setKey(v);
            setKeyEdited(true);
          }}
        />
      </div>
      {add.error && <Notice tone="error">{add.error}</Notice>}
      <div className="btn-row">
        <Button busy={add.busy} disabled={name.trim() === '' || !keyOk} onClick={() => void add.run()}>
          Add team
        </Button>
      </div>
    </Card>
  );
}

function MemberList({ team }: { team: TeamView }) {
  if (team.members.length === 0) return <p className="muted small">No members yet.</p>;
  return (
    <ul className="is-members" aria-label={`${team.name} members`}>
      {team.members.map((m) => (
        <li key={m.staff_id} className="is-member" title={m.is_lead ? `${m.name} (lead)` : m.name}>
          <Avatar name={m.name} size={32} tone={m.is_lead ? 'gold' : 'navy'} />
          {m.is_lead && <Star className="is-member__star" size={13} fill="currentColor" aria-hidden />}
          <span className="sr-only">{m.is_lead ? `${m.name}, lead` : m.name}</span>
        </li>
      ))}
    </ul>
  );
}

function MembersEditor({
  team,
  staff,
  staffReady,
  onSaved,
  onCancel,
}: {
  team: TeamView;
  staff: StaffRow[];
  /** The staff list has loaded without error. Until then Save is off: an empty list would save a team with no members. */
  staffReady: boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  // staff id → is lead; a member that is not in the list of active staff cannot be kept (the server refuses it).
  const [picked, setPicked] = useState(() => new Map(team.members.map((m) => [m.staff_id, m.is_lead])));
  const active = staff.filter((s) => s.active);
  const gone = team.members.filter((m) => !active.some((s) => s.id === m.staff_id));
  const save = useAction(async () => {
    const members = active.filter((s) => picked.has(s.id)).map((s) => ({ staff_id: s.id, is_lead: picked.get(s.id) === true }));
    try {
      await saveMembers(team.id, members);
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    onSaved();
  });
  const toggle = (id: number, on: boolean) =>
    setPicked((prev) => {
      const next = new Map(prev);
      if (on) next.set(id, false);
      else next.delete(id);
      return next;
    });
  return (
    <div className="stack">
      {active.length === 0 && <Empty>No active staff yet.</Empty>}
      <ul className="is-pick">
        {active.map((s) => {
          const member = picked.has(s.id);
          return (
            <li key={s.id} className="is-pick__row">
              <label className="is-check">
                <input type="checkbox" checked={member} onChange={(e) => toggle(s.id, e.target.checked)} />
                <span>{staffName(s)}</span>
              </label>
              <label className="is-check">
                <input
                  type="checkbox"
                  checked={picked.get(s.id) === true}
                  disabled={!member}
                  aria-label={`${staffName(s)} is a lead`}
                  onChange={(e) => setPicked((prev) => new Map(prev).set(s.id, e.target.checked))}
                />
                <span>Lead</span>
              </label>
            </li>
          );
        })}
      </ul>
      {gone.length > 0 && <p className="muted small">Staff who are no longer active come off the team when you save.</p>}
      {save.error && <Notice tone="error">{save.error}</Notice>}
      <div className="btn-row">
        <Button small busy={save.busy} disabled={!staffReady} onClick={() => void save.run()}>
          Save members
        </Button>
        <Button small variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

type Mode = 'view' | 'rename' | 'members' | 'delete';

function TeamCard({ team, staff, staffReady, onChanged }: { team: TeamView; staff: StaffRow[]; staffReady: boolean; onChanged: () => void }) {
  const [mode, setMode] = useState<Mode>('view');
  const [name, setName] = useState(team.name);
  const rename = useAction(async () => {
    try {
      await renameTeam(team.id, name.trim());
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    setMode('view');
    onChanged();
  });
  const remove = useAction(async () => {
    try {
      await removeTeam(team.id);
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    onChanged();
  });
  const done = () => {
    setMode('view');
    onChanged();
  };
  return (
    <Card
      className="is-team"
      title={
        <div className="is-team__head">
          <h3>{team.name}</h3>
          <code className="is-key">{team.key}</code>
        </div>
      }
    >
      <MemberList team={team} />
      {mode === 'view' && (
        <div className="btn-row">
          <Button small variant="secondary" onClick={() => setMode('members')}>
            Members
          </Button>
          <Button
            small
            variant="secondary"
            onClick={() => {
              setName(team.name);
              rename.setError(null);
              setMode('rename');
            }}
          >
            Rename
          </Button>
          <Button
            small
            variant="ghost"
            onClick={() => {
              remove.setError(null);
              setMode('delete');
            }}
          >
            Delete
          </Button>
        </div>
      )}
      {mode === 'rename' && (
        <div className="stack">
          <Field label={`Name of ${team.name}`} hideLabel value={name} maxLength={60} onChange={setName} />
          {rename.error && <Notice tone="error">{rename.error}</Notice>}
          <div className="btn-row">
            <Button small busy={rename.busy} disabled={name.trim() === '' || name.trim() === team.name} onClick={() => void rename.run()}>
              Save name
            </Button>
            <Button small variant="ghost" onClick={() => setMode('view')}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {mode === 'members' && <MembersEditor team={team} staff={staff} staffReady={staffReady} onSaved={done} onCancel={() => setMode('view')} />}
      {mode === 'delete' && (
        <div className="stack">
          <Notice tone="warn">Delete “{team.name}”? Resolved conversations keep their history but lose this team. Scenarios that hand to it will show as missing on the board.</Notice>
          {remove.error && <Notice tone="error">{remove.error}</Notice>}
          <div className="btn-row">
            <Button small variant="danger" busy={remove.busy} onClick={() => void remove.run()}>
              Delete team
            </Button>
            <Button small variant="ghost" onClick={() => setMode('view')}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** Teams and their members. `onChanged` tells the page that the set of teams or members changed, for the sections that read them. */
export function TeamsSection({ onChanged }: { onChanged: () => void }) {
  const teams = useLoad(loadTeams, []);
  const staff = useLoad(loadStaff, []);
  const changed = () => {
    teams.reload();
    onChanged();
  };
  return (
    <div className="stack">
      {teams.error && <Notice tone="error">{teams.error}</Notice>}
      {staff.error && <Notice tone="error">{staff.error}</Notice>}
      {!teams.data && !teams.error && <Spinner />}
      {teams.data && teams.data.length === 0 && <Empty>No teams yet. Add the first one below.</Empty>}
      <div className="is-teams">
        {teams.data?.map((t) => <TeamCard key={`${t.id}:${t.name}:${t.members.map((m) => `${m.staff_id}${m.is_lead ? '*' : ''}`).join(',')}`} team={t} staff={staff.data ?? []} staffReady={staff.data !== null && staff.error === null} onChanged={changed} />)}
      </div>
      <AddTeam onAdded={changed} />
    </div>
  );
}
