import { ArrowUp, Ban, Mail, Pause, RotateCw, Sparkles, User, type LucideIcon } from 'lucide-react';
import { useMemo, useState, type KeyboardEvent } from 'react';
import { CountText } from '../useTween';
import {
  buildFlow,
  CHIP_GAP,
  CHIP_H,
  chipArea,
  chipLayout,
  END_CHIPS_W,
  EVENT_CHIPS_W,
  EVENT_RADIUS,
  eventBox,
  eventChipsTop,
  FONT,
  GATEWAY_RADIUS,
  LANE_LABEL_W,
  MARK_X,
  nodeAriaLabel,
  ROW_HEIGHT,
  SUBPROCESS_HEAD,
  type Flow,
  type FlowChip,
  type FlowInput,
  type FlowNode,
} from './flow';
import './diagram.css';

/** The retired lead-type diagram's markers, kept for FlowDiagram until the workflow pages (FD-45) reword it: who does the step, the boundary events, the loop. */
const LEAD_ICONS: Record<string, LucideIcon> = {
  opening: Mail,
  classify: Sparkles,
  qualify: Sparkles,
  'needs-agent': Mail,
  assign: User,
  handover: Mail,
  contacted: User,
  viewing: User,
  'b-0': Pause,
  'b-1': ArrowUp,
  'b-2': Ban,
  loop: RotateCw,
};
const LEAD_HINT = 'Tap a step with an envelope to read its message. The AI asks the fields in the order the chat allows.';
const LEAD_WORDS: FlowWords = {
  rowOn: 'required',
  rowOff: 'optional',
  empty: 'No fields: add some in the editor.',
  noTip: 'No message set.',
  openLabel: (label) => `${label}: show the message`,
};

/** The renderer's own words come from its caller: the pills on a step row, an empty step list, an empty tip, a button's name. */
export interface FlowWords {
  /** the pill on a step row marked `required`, and on one that is not; no text, no pill */
  rowOn?: string;
  rowOff?: string;
  /** shown inside a step list that has no rows */
  empty?: string;
  /** the tip box when a step's tip is blank */
  noTip?: string;
  /** the accessible name of a step that opens a tip */
  openLabel?: (label: string) => string;
}

/** Icons by node id. A boundary event looks its icon up by its id; `loop` is the marker on a step list that repeats. */
type FlowIcons = Record<string, LucideIcon>;

export function FlowDiagram({ input }: { input: FlowInput }) {
  const flow = useMemo(() => buildFlow(input), [input]);
  const summary = `Flow for ${input.label}: a lead arrives from a portal or WhatsApp, the AI asks ${input.fields.length} questions `
    + `(${flow.requiredCount} required), marks it qualified, Medical RevOps hands it to an agent or asks the admin for one, `
    + 'and the agent takes it to contacted, viewing, won or lost.';
  return <FlowSvg flow={flow} label={summary} icons={LEAD_ICONS} hint={LEAD_HINT} words={LEAD_WORDS} />;
}

/** True for the keys that press a focused button-like node. */
export const isActivationKey = (key: string): boolean => key === 'Enter' || key === ' ';

/**
 * The SVG body, with the tip box and hint under it. It carries no words of its own: `label`, `hint`, `words` and `icons`
 * are the caller's. `selected` and `onSelect` make the nodes marked `selectable` focusable buttons (the workflow diagrams);
 * a diagram that sets neither draws exactly as it always has.
 */
export function FlowSvg({ flow, label, icons = {}, hint, words = {}, selected = null, onSelect }: { flow: Flow; label: string; icons?: FlowIcons; hint?: string; words?: FlowWords; selected?: string | null; onSelect?: (nodeId: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const opened = flow.nodes.find((n) => n.id === open);
  const tip = opened && opened.kind === 'send' ? opened.tip : undefined;

  return (
    <div className="flow">
      {/* An img hides what is inside it from a screen reader: a diagram with buttons in it is a group. */}
      <svg viewBox={`0 0 ${flow.width} ${flow.height}`} role={onSelect ? 'group' : 'img'} aria-label={label} className="flow__svg">
        <defs>
          <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0 L10 5 L0 10 z" className="flow__arrowhead" />
          </marker>
        </defs>

        {flow.lanes.map((l, i) => (
          <g key={l.id}>
            <rect x={0} y={l.y} width={flow.width} height={l.h} className={`flow__lane${i % 2 ? ' flow__lane--alt' : ''}`} />
            <rect x={0} y={l.y} width={LANE_LABEL_W} height={l.h} className={`flow__lane-band flow__lane-band--${l.tone}`} />
            <text
              x={LANE_LABEL_W / 2}
              y={l.y + l.h / 2}
              transform={`rotate(-90 ${LANE_LABEL_W / 2} ${l.y + l.h / 2})`}
              className="flow__lane-title"
              textAnchor="middle"
              dominantBaseline="central"
            >
              {l.title}
            </text>
          </g>
        ))}

        {flow.marks?.map((m, i) => (
          <text key={i} x={MARK_X} y={m.y} textAnchor="end" dominantBaseline="central" className="flow__mark">{m.text}</text>
        ))}

        {flow.edges.map((e) => {
          const [lx, ly] = e.points[0] ?? [0, 0];
          const horizontal = e.points.length > 1 && e.points[1]?.[1] === ly;
          return (
            <g key={e.id}>
              <polyline points={e.points.map((p) => p.join(',')).join(' ')} className={`flow__edge${e.traffic ? ` flow__edge--traffic flow__edge--t${e.traffic}` : ''}`} markerEnd="url(#flow-arrow)" />
              {e.label && (
                <text x={horizontal ? lx + (lx > (e.points[1]?.[0] ?? lx) ? -6 : 6) : lx + 6} y={horizontal ? ly - 5 : ly + 13} className="flow__edge-label" textAnchor={horizontal && lx > (e.points[1]?.[0] ?? lx) ? 'end' : 'start'}>
                  {e.label}
                </text>
              )}
            </g>
          );
        })}

        {flow.nodes.map((n) => <Node key={n.id} node={n} icons={icons} words={words} open={open === n.id} onOpen={(id) => setOpen((cur) => (cur === id ? null : id))} selected={selected === n.id} {...(onSelect ? { onSelect } : {})} />)}
      </svg>

      {tip !== undefined && opened?.kind === 'send' ? (
        <div className="flow__tip">
          <strong>{opened.label.join(' ')}</strong>
          <p dir="auto">{tip.trim() || words.noTip}</p>
        </div>
      ) : (
        hint !== undefined && <p className="muted small flow__hint">{hint}</p>
      )}
    </div>
  );
}

/** A row of chips, wrapped to `width`, with its top-left at (x, y). */
function Chips({ chips, x, y, width }: { chips: FlowChip[]; x: number; y: number; width: number }) {
  // A box with no counts draws nothing here, so a diagram without live data is exactly the box it was.
  if (chips.length === 0) return null;
  return (
    <g className="flow__chips" transform={`translate(${x} ${y})`}>
      {chipLayout(chips, width).map(({ chip, x: cx, row, w }, i) => {
        const cy = row * (CHIP_H + CHIP_GAP);
        return (
          <g key={i}>
            <rect x={cx} y={cy} width={w} height={CHIP_H} rx={CHIP_H / 2} className={`flow__chip flow__chip--${chip.tone}`} />
            <text x={cx + w / 2} y={cy + CHIP_H / 2 + 0.5} textAnchor="middle" dominantBaseline="central" className={`flow__chip-text flow__chip-text--${chip.tone}`}>
              <CountText text={chip.text} />
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** The props that make a node a focusable button: the same for a box and for a start event. */
function buttonProps(n: FlowNode, pressed: boolean, onSelect: (id: string) => void) {
  return {
    role: 'button',
    tabIndex: 0,
    'aria-pressed': pressed,
    'aria-label': nodeAriaLabel(n as { label: string[]; chips?: FlowChip[] }),
    onClick: () => onSelect(n.id),
    onKeyDown: (e: KeyboardEvent) => {
      if (isActivationKey(e.key)) {
        e.preventDefault();
        onSelect(n.id);
      }
    },
  };
}

function Node({ node: n, icons, words, open, onOpen, selected, onSelect }: { node: FlowNode; icons: FlowIcons; words: FlowWords; open: boolean; onOpen: (id: string) => void; selected: boolean; onSelect?: (id: string) => void }) {
  switch (n.kind) {
    case 'start':
    case 'end': {
      const tone = n.kind === 'start' ? 'start' : n.tone ?? 'muted';
      const pick = n.kind === 'start' && n.selectable === true && onSelect !== undefined;
      const chips = n.chips ?? [];
      const lines = n.label.length;
      return (
        <g className={pick ? `flow__task flow__task--selectable${selected ? ' flow__task--selected' : ''}` : undefined} {...(pick ? buttonProps(n, selected, onSelect) : {})}>
          {pick && <rect {...eventBox(n)} rx={9} className="flow__hit" />}
          <circle cx={n.x} cy={n.y} r={EVENT_RADIUS} className={`flow__event flow__event--${n.kind} flow__event--${tone}${n.look ? ` flow__event--${n.look}` : ''}`} />
          {/* A start event's arrow leaves from its bottom, so its name sits beside it. */}
          {n.label.map((line, i) => n.kind === 'start' ? (
            <text key={i} x={n.x + EVENT_RADIUS + 6} y={n.y + i * 11} dominantBaseline="central" className={n.look && i === 0 ? 'flow__label' : 'flow__sub'}>
              {line}
            </text>
          ) : (
            <text key={i} x={n.x} y={n.y + EVENT_RADIUS + 12 + i * 11} textAnchor="middle" className="flow__sub">
              {line}
            </text>
          ))}
          {n.kind === 'start' ? (
            <Chips chips={chips} x={n.x + EVENT_RADIUS + 6} y={eventChipsTop(n.y, lines)} width={EVENT_CHIPS_W} />
          ) : (
            <Chips chips={chips} x={n.x - Math.max(0, ...chipLayout(chips, END_CHIPS_W).map((c) => c.x + c.w)) / 2} y={n.y + EVENT_RADIUS + 12 + (lines - 1) * 11 + 9} width={END_CHIPS_W} />
          )}
          {pick && selected && <rect {...eventBox(n)} rx={9} className="flow__ring" />}
        </g>
      );
    }
    case 'task':
    case 'send': {
      const Icon = icons[n.id];
      const clickable = n.kind === 'send' && n.tip !== undefined;
      const pick = n.selectable === true && onSelect !== undefined;
      const area = chipArea(n.chips, n.w);
      const lines = n.label.length + n.sub.length;
      const firstY = n.y + (n.h - area) / 2 - ((lines - 1) * 11) / 2 + 1;
      const cls = `flow__task${n.dim ? ' flow__task--dim' : ''}${clickable ? ' flow__task--clickable' : ''}${open ? ' flow__task--open' : ''}${pick ? ` flow__task--selectable${selected ? ' flow__task--selected' : ''}` : ''}`;
      return (
        <g
          className={cls}
          {...(pick
            ? buttonProps(n, selected, onSelect)
            : clickable
              ? {
                  role: 'button',
                  tabIndex: 0,
                  'aria-pressed': open,
                  'aria-label': words.openLabel ? words.openLabel(n.label.join(' ')) : n.label.join(' '),
                  onClick: () => onOpen(n.id),
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpen(n.id);
                    }
                  },
                }
              : {})}
        >
          {n.pulse && <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={9} className="flow__pulse" />}
          <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={9} className={`flow__box${n.look ? ` flow__box--${n.look}` : ''}`} />
          {Icon && <Icon x={n.x + 6} y={n.y + 6} width={12} height={12} className={`flow__icon${n.kind === 'send' ? ' flow__icon--send' : ''}`} aria-hidden />}
          {n.label.map((line, i) => (
            <text key={`l${i}`} x={n.x + n.w / 2 + 6} y={firstY + i * 12} textAnchor="middle" dominantBaseline="central" className="flow__label">
              {line}
            </text>
          ))}
          {n.sub.map((line, i) => (
            <text key={`s${i}`} x={n.x + n.w / 2 + 6} y={firstY + (n.label.length + i) * 11 + 1} textAnchor="middle" dominantBaseline="central" className="flow__sub">
              {line}
            </text>
          ))}
          <Chips chips={n.chips ?? []} x={n.x + 8} y={n.y + n.h - area} width={n.w - 16} />
          {pick && selected && <rect x={n.x - 3} y={n.y - 3} width={n.w + 6} height={n.h + 6} rx={11} className="flow__ring" />}
        </g>
      );
    }
    case 'gateway': {
      const r = GATEWAY_RADIUS;
      const d = 7;
      const right = n.labelSide === 'right';
      return (
        <g>
          <polygon points={`${n.x},${n.y - r} ${n.x + r},${n.y} ${n.x},${n.y + r} ${n.x - r},${n.y}`} className="flow__gateway" />
          <path d={`M${n.x - d} ${n.y - d} L${n.x + d} ${n.y + d} M${n.x + d} ${n.y - d} L${n.x - d} ${n.y + d}`} className="flow__gateway-x" />
          {n.label.map((line, i) => (
            <text
              key={i}
              x={right ? n.x + r + 8 : n.x - r - 8}
              y={n.y - ((n.label.length - 1) * 12) / 2 + i * 12}
              textAnchor={right ? 'start' : 'end'}
              dominantBaseline="central"
              className={i === 0 ? 'flow__label' : 'flow__sub'}
            >
              {line}
            </text>
          ))}
        </g>
      );
    }
    case 'boundary': {
      const Icon = icons[n.id];
      const r = 10;
      return (
        <g>
          <circle cx={n.x} cy={n.y} r={r} className="flow__boundary" />
          <circle cx={n.x} cy={n.y} r={r - 3} className="flow__boundary flow__boundary--inner" />
          {Icon && <Icon x={n.x - 4.5} y={n.y - 4.5} width={9} height={9} className="flow__icon flow__icon--boundary" aria-hidden />}
          {n.label.map((line, i) => (
            <text key={i} x={n.x + r + 5} y={n.y - 5 + i * 11} dominantBaseline="central" className={i === 0 ? 'flow__boundary-label' : 'flow__sub'}>
              {line}
            </text>
          ))}
        </g>
      );
    }
    case 'subprocess':
      return (
        <g>
          <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={11} className="flow__box flow__box--sub" />
          <text x={n.x + 12} y={n.y + 20} className="flow__label">{n.title}</text>
          {n.rows.length === 0 && (
            <text x={n.x + 12} y={n.y + SUBPROCESS_HEAD + 10} className="flow__sub">{words.empty}</text>
          )}
          {n.rows.map((r, i) => {
            const y = n.y + SUBPROCESS_HEAD + i * ROW_HEIGHT;
            return (
              <g key={i}>
                <title>{r.full}</title>
                <circle cx={n.x + 16} cy={y + 8} r={2.6} className={r.required ? 'flow__dot flow__dot--req' : 'flow__dot'} />
                <text x={n.x + 26} y={y + 8} dominantBaseline="central" className="flow__row" style={{ fontSize: FONT.row }}>
                  {r.label}
                </text>
                {(r.required ? words.rowOn : words.rowOff) && (
                  <>
                    <rect x={n.x + n.w - 72} y={y} width={52} height={16} rx={8} className={r.required ? 'flow__pill flow__pill--req' : 'flow__pill'} />
                    <text x={n.x + n.w - 46} y={y + 8} textAnchor="middle" dominantBaseline="central" className="flow__pill-text">
                      {r.required ? words.rowOn : words.rowOff}
                    </text>
                  </>
                )}
              </g>
            );
          })}
          {/* BPMN loop marker: the step repeats until the gateway lets the lead through. */}
          {icons.loop && <icons.loop x={n.x + n.w / 2 - 6} y={n.y + n.h - 16} width={12} height={12} className="flow__icon" aria-hidden />}
        </g>
      );
  }
}
