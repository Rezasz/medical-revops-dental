import type { DemoNotice } from '@contracts';
import { DEMO_NOTE_TOOLTIP, noteText } from './model';
import './demo.css';

/** One quiet line saying a page's figures include the generated demo history. Nothing without a notice. */
export function DemoDataNote({ notice }: { notice: DemoNotice | null }) {
  const text = noteText(notice);
  if (text === null) return null;
  return (
    <p className="demo-note" title={DEMO_NOTE_TOOLTIP}>
      {text}
    </p>
  );
}
