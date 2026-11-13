import type { SiteSection } from '@contracts';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Select, Toggle } from '../../../ui';
import { EditorField } from './EditorField';
import { problemAt, SECTION_FIELDS, valueAt, type EditorAction, type FieldDef, type FieldProblem } from './editor';
import type { RewriteDeps } from './RewriteButton';
import type { FieldIssue } from '@contracts';

interface Ctx {
  section: SiteSection;
  problems: readonly FieldProblem[];
  issues: readonly FieldIssue[];
  readOnly: boolean;
  deps: RewriteDeps | null;
  dispatch(a: EditorAction): void;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The fields of `defs` under `prefix` ('' or 'items.2.'), one control per field. */
function Fields({ defs, prefix, ctx, rows }: { defs: FieldDef[]; prefix: string; ctx: Ctx; rows?: number }) {
  const { section, readOnly } = ctx;
  return (
    <>
      {defs.map((d) => {
        const path = prefix + d.name;
        const set = (value: unknown) => ctx.dispatch({ type: 'field.set', id: section.id, field: path, value });
        switch (d.type) {
          case 'text':
            return (
              <EditorField
                key={path}
                label={d.label}
                value={str(valueAt(section, path))}
                max={d.max}
                multiline={d.multiline}
                rows={rows ?? (d.max > 200 ? 4 : 3)}
                sectionId={section.id}
                field={path}
                onChange={set}
                disabled={readOnly}
                issues={ctx.issues.filter((i) => i.section_id === section.id && i.field === path)}
                problem={problemAt(ctx.problems, section.id, path)}
                deps={ctx.deps}
              />
            );
          case 'select':
            return <Select key={path} label={d.label} value={str(valueAt(section, path))} onChange={set} options={d.options} disabled={readOnly} />;
          case 'toggle':
            return <Toggle key={path} checked={valueAt(section, path) === true} onChange={set} label={d.label} disabled={readOnly} />;
          case 'readonly':
            return (
              <div key={path} className="field">
                <span className="field__label">{d.label}</span>
                <span className="editor-readonly">{str(valueAt(section, path))}</span>
              </div>
            );
          case 'list':
            return <ListFields key={path} def={d} ctx={ctx} />;
        }
      })}
    </>
  );
}

function ListFields({ def, ctx }: { def: Extract<FieldDef, { type: 'list' }>; ctx: Ctx }) {
  const { section, readOnly } = ctx;
  const items = valueAt(section, def.name);
  const list = Array.isArray(items) ? (items as unknown[]) : [];
  const remove = (index: number) => ctx.dispatch({ type: 'list.remove', id: section.id, list: def.name, index });
  return (
    <div className="editor-list" role="group" aria-label={def.label}>
      <div className="editor-list__head">
        <span className="field__label">{def.label}</span>
        <span className="muted small">
          {list.length} of {def.max}
        </span>
      </div>
      {list.map((item, i) => {
        const key = `${def.name}.${i}`;
        const label = `${def.noun[0]?.toUpperCase() ?? ''}${def.noun.slice(1)} ${i + 1}`;
        return (
          <div key={i} className="editor-item" role="group" aria-label={label}>
            {def.item.type === 'fields' ? (
              <Fields defs={def.item.fields} prefix={`${key}.`} ctx={ctx} rows={2} />
            ) : (
              <EditorField
                label={label}
                value={str(item)}
                max={def.item.max}
                multiline={false}
                sectionId={section.id}
                field={key}
                onChange={(v) => ctx.dispatch({ type: 'field.set', id: section.id, field: key, value: v })}
                disabled={readOnly}
                issues={ctx.issues.filter((x) => x.section_id === section.id && x.field === key)}
                problem={problemAt(ctx.problems, section.id, key)}
                deps={ctx.deps}
              />
            )}
            <Button variant="ghost" small disabled={readOnly || list.length <= def.min} aria-label={`Remove ${label.toLowerCase()}`} onClick={() => remove(i)}>
              <Trash2 size={14} aria-hidden /> Remove
            </Button>
          </div>
        );
      })}
      <Button variant="secondary" small disabled={readOnly || list.length >= def.max} onClick={() => ctx.dispatch({ type: 'list.add', id: section.id, list: def.name })}>
        <Plus size={14} aria-hidden /> Add {def.noun}
      </Button>
    </div>
  );
}

/** The selected section's form: one control per field of its kind, in FD-67's order and with FD-67's caps. */
export function SectionFields(ctx: Ctx) {
  return (
    <div className="editor-card">
      <Fields defs={SECTION_FIELDS[ctx.section.kind]} prefix="" ctx={ctx} />
    </div>
  );
}
