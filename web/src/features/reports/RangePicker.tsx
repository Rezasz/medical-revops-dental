import { useEffect, useState } from 'react';
import { Button, Field, Segmented } from '../../ui';
import { customRangeProblem, PRESET_OPTIONS, type RangeSel } from './model';

type Choice = 'today' | '7d' | '30d' | '90d' | 'custom';

/** Today / 7 days / 30 days / 90 days as a Segmented control, and a Custom popover with two dates. */
export function RangePicker({ value, onChange, today }: { value: RangeSel; onChange: (r: RangeSel) => void; today: string }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('preset' in value ? today : value.from);
  const [to, setTo] = useState('preset' in value ? today : value.to);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const choice: Choice = open || !('preset' in value) ? 'custom' : value.preset;

  const pick = (c: Choice) => {
    if (c === 'custom') {
      setProblem(null);
      setOpen((o) => !o);
      return;
    }
    setOpen(false);
    onChange({ preset: c });
  };

  const apply = () => {
    const found = customRangeProblem(from, to, today);
    setProblem(found);
    if (found !== null) return;
    setOpen(false);
    onChange({ from, to });
  };

  return (
    <div className="rpt-range">
      <Segmented<Choice> label="Date range" value={choice} onChange={pick} options={[...PRESET_OPTIONS, { value: 'custom', label: 'Custom' }]} />
      {open && (
        <div className="rpt-range__pop" role="dialog" aria-label="Custom date range">
          <Field label="From" type="date" value={from} onChange={setFrom} />
          <Field label="To" type="date" value={to} onChange={setTo} />
          {problem !== null && (
            <p className="rpt-range__problem" role="alert">
              {problem}
            </p>
          )}
          <div className="rpt-range__actions">
            <Button variant="ghost" small onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button small onClick={apply}>
              Apply
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
