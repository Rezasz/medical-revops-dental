import type { CadenceStep } from '@contracts';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { Field, Select } from '../../ui';
import { NumberField } from './AudienceFields';
import { scenarioOptions, timingWords, windowWarning } from './editor';
import { stepKindWords } from './model';
import { TemplateField } from './TemplateField';

export const KIND_OPTIONS: { value: CadenceStep['kind']; label: string }[] = [
  { value: 'message', label: 'Message' },
  { value: 'assistant', label: 'Assistant conversation' },
  { value: 'call', label: 'Call (the assistant calls; a text if no answer)' },
  { value: 'task', label: 'Task' },
];
const CHANNEL_OPTIONS = [
  { value: 'sms' as const, label: 'SMS' },
  { value: 'email' as const, label: 'Email' },
  { value: 'preferred' as const, label: 'Their preferred channel' },
];
/** An assistant step names a scenario that is gone: the key stays selected, flagged. */
export const MISSING = 'Missing scenario';

export interface StepCardProps {
  step: CadenceStep;
  index: number;
  count: number;
  anchor: 'date' | 'instant';
  anchorLabel: string;
  fields: string[];
  scenarios: { key: string; title: string }[] | null;
  teams: { key: string; name: string }[];
  practice: string;
  disabled: boolean;
  errors: Record<string, string[]>;
  onPatch: (patch: Partial<CadenceStep>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}

const none: string[] = [];

/** One step's card (FD-46): its timing, its kind and what that kind needs, and the buttons that move or remove it. */
export function StepCard(p: StepCardProps) {
  const { step, errors, disabled } = p;
  const uid = useId();
  const err = (field: string): string[] => errors[field] ?? none;
  const timing = step.timing;
  const at = 'day' in timing ? (timing.at ?? '10:00') : null;
  const warn = 'day' in timing ? windowWarning(timing.at) : null;
  const channel = step.kind === 'message' || step.kind === 'assistant' ? step.channel : 'sms';
  const canEmail = channel !== 'sms';
  const scen = step.kind === 'assistant' ? scenarioOptions(p.scenarios, step.scenario_key) : null;
  const title = step.label?.trim() || stepKindWords(step, { teams: Object.fromEntries(p.teams.map((t) => [t.key, t.name])) });

  const textOf = step.kind === 'call' ? step.fallback : step.kind === 'task' ? null : step;
  const setText = (patch: { template?: string; template_es?: string }): void => {
    if (step.kind === 'call') onFallback(patch);
    else p.onPatch(patch as Partial<CadenceStep>);
  };
  const onFallback = (patch: { template?: string; template_es?: string }): void => {
    if (step.kind === 'call') p.onPatch({ fallback: { ...step.fallback, ...patch } });
  };

  return (
    <li id={`wf-card-${step.id}`} className={`wf-step${errorsOf(errors) ? ' wf-step--bad' : ''}`} tabIndex={-1} aria-labelledby={`${uid}-h`}>
      <div className="wf-step__head">
        <h4 id={`${uid}-h`} className="wf-step__title" dir="auto">{p.index + 1}. {title}</h4>
        <span className="wf-step__mark muted small">{step.id}</span>
        {!disabled && (
          <span className="wf-step__buttons">
            <button type="button" className="icon-btn" aria-label="Move up" disabled={p.index === 0} onClick={() => p.onMove(-1)}><ArrowUp size={16} aria-hidden /></button>
            <button type="button" className="icon-btn" aria-label="Move down" disabled={p.index === p.count - 1} onClick={() => p.onMove(1)}><ArrowDown size={16} aria-hidden /></button>
            <button type="button" className="icon-btn" aria-label="Remove" disabled={p.count <= 1} onClick={p.onRemove}><Trash2 size={16} aria-hidden /></button>
          </span>
        )}
      </div>

      <div className="wf-step__grid">
        <NumberField
          label={'day' in timing ? 'Day (before the due date is negative)' : 'Hours after the start'}
          value={'day' in timing ? timing.day : timing.hours}
          disabled={disabled}
          hint={timingWords(timing, p.anchor, p.anchorLabel)}
          error={err('timing')[0] ?? null}
          onCommit={(n) => p.onPatch({ timing: 'day' in timing ? { ...timing, day: n } : { hours: n } })}
        />
        {at !== null && (
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-at`}>Time of day</label>
            <input id={`${uid}-at`} className="input" type="time" step={900} value={at} disabled={disabled} onChange={(e) => e.target.value && 'day' in timing && p.onPatch({ timing: { ...timing, at: e.target.value } })} />
            {warn && <span className="field__hint wf-step__warn">{warn}</span>}
          </div>
        )}
        <Select<CadenceStep['kind']> label="Kind" value={step.kind} options={KIND_OPTIONS} disabled={disabled} onChange={(kind) => !disabled && p.onPatch({ kind } as Partial<CadenceStep>)} />
        <Field label="Name (optional)" value={step.label ?? ''} maxLength={60} disabled={disabled} onChange={(v) => p.onPatch({ label: v })} />
      </div>

      {(step.kind === 'message' || step.kind === 'assistant') && (
        <Select<'sms' | 'email' | 'preferred'> label="Channel" value={step.channel} options={CHANNEL_OPTIONS} disabled={disabled} onChange={(c) => !disabled && p.onPatch({ channel: c } as Partial<CadenceStep>)} />
      )}
      {step.kind === 'call' && <p className="muted small">Sent by SMS the next practice day when nobody answers, or at once when no phone line is connected.</p>}

      {step.kind === 'assistant' && scen && (
        <div className="field">
          <Select<string> label="Scenario" value={step.scenario_key} options={scen.options} disabled={disabled} onChange={(k) => !disabled && p.onPatch({ scenario_key: k } as Partial<CadenceStep>)} />
          {scen.missing && <span className="field__error wf-missing">{MISSING}</span>}
          {err('scenario_key').map((e) => (
            <span key={e} className="field__error">{e}</span>
          ))}
        </div>
      )}

      {textOf && (
        <TemplateField
          id={`${uid}-t`}
          value={textOf.template}
          valueEs={textOf.template_es ?? ''}
          onChange={(v) => setText({ template: v })}
          onChangeEs={(v) => setText({ template_es: v })}
          fields={p.fields}
          practice={p.practice}
          channel={channel}
          disabled={disabled}
          errors={err('template')}
          errorsEs={err('template_es')}
          label={step.kind === 'call' ? 'Text if no answer' : 'Message'}
        />
      )}
      {canEmail && (step.kind === 'message' || step.kind === 'assistant') && (
        <Field label="Email subject" value={step.subject ?? ''} disabled={disabled} error={err('subject')[0] ?? null} onChange={(v) => p.onPatch({ subject: v } as Partial<CadenceStep>)} />
      )}

      {step.kind === 'task' && (
        <div className="wf-step__grid">
          <div className="field">
            <Select<string>
              label="Team"
              value={step.team_key}
              options={[...(p.teams.some((t) => t.key === step.team_key) ? [] : [{ value: step.team_key, label: step.team_key || 'Pick a team' }]), ...p.teams.map((t) => ({ value: t.key, label: t.name }))]}
              disabled={disabled}
              onChange={(k) => !disabled && p.onPatch({ team_key: k } as Partial<CadenceStep>)}
            />
            {err('team_key').map((e) => (
              <span key={e} className="field__error">{e}</span>
            ))}
          </div>
          <Field label="Task title" value={step.title} maxLength={120} disabled={disabled} error={err('title')[0] ?? null} onChange={(v) => p.onPatch({ title: v } as Partial<CadenceStep>)} />
        </div>
      )}

      {err('other').map((e) => (
        <span key={e} className="field__error">{e}</span>
      ))}
    </li>
  );
}

const errorsOf = (e: Record<string, string[]>): boolean => Object.values(e).some((l) => l.length > 0);

