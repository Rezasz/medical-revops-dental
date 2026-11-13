import type { FieldIssue, PageContent } from '@contracts';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Menu } from '../../../ui';
import { addableKinds, MAX_SECTIONS, SECTION_LABEL, SECTION_TAG, sectionName, type EditorAction, type FieldProblem } from './editor';

/**
 * The page's sections as rows (plan FD-68): name and kind tag, with move up, move down and remove on the chosen one,
 * and "Add section" under them. No drag and drop. A row with an issue or a problem carries a small amber mark.
 */
export function SectionList({ content, selectedId, onSelect, readOnly, issues, problems, dispatch }: {
  content: PageContent;
  selectedId: string;
  onSelect(id: string): void;
  readOnly: boolean;
  issues: readonly FieldIssue[];
  problems: readonly FieldProblem[];
  dispatch(a: EditorAction): void;
}) {
  const kinds = addableKinds(content);
  const last = content.sections.length - 1;
  return (
    <div className="editor-sections">
      <ul className="editor-sections__rows">
        {content.sections.map((s, i) => {
          const on = s.id === selectedId;
          const flagged = issues.some((x) => x.section_id === s.id) || problems.some((x) => x.section_id === s.id);
          const name = sectionName(content, s.id);
          return (
            <li key={s.id} className={`editor-section ${on ? 'editor-section--on' : ''}`}>
              <button type="button" className="editor-section__pick" aria-pressed={on} onClick={() => onSelect(s.id)}>
                <span className="editor-section__name">
                  {name}
                  {flagged && <i className="editor-section__flag" role="img" aria-label="Needs a look" />}
                </span>
                <span className="editor-section__tag">{SECTION_TAG[s.kind]}</span>
              </button>
              {on && !readOnly && (
                <span className="editor-section__tools">
                  <button type="button" className="editor-mini" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => dispatch({ type: 'section.move', id: s.id, dir: -1 })}>
                    <ArrowUp size={14} aria-hidden />
                  </button>
                  <button type="button" className="editor-mini" aria-label={`Move ${name} down`} disabled={i === last} onClick={() => dispatch({ type: 'section.move', id: s.id, dir: 1 })}>
                    <ArrowDown size={14} aria-hidden />
                  </button>
                  <button type="button" className="editor-mini" aria-label={`Remove ${name}`} disabled={content.sections.length <= 1} onClick={() => dispatch({ type: 'section.remove', id: s.id })}>
                    <Trash2 size={14} aria-hidden />
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="editor-sections__add">
        <Menu
          small
          variant="secondary"
          disabled={readOnly || kinds.length === 0}
          title={kinds.length === 0 ? `A page holds at most ${MAX_SECTIONS} sections` : undefined}
          label={
            <>
              <Plus size={14} aria-hidden /> Add section
            </>
          }
          items={kinds.map((kind) => ({ key: kind, label: SECTION_LABEL[kind], onSelect: () => dispatch({ type: 'section.add', kind }) }))}
        />
        <span className="muted small">
          {content.sections.length} of {MAX_SECTIONS}
        </span>
      </div>
    </div>
  );
}
