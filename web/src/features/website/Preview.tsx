import type { SitePageSummary } from '@contracts';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { serverNowMs } from '../../lib/clock';
import { Segmented } from '../../ui';
import { fitScale, previewFrame, publishedLine, type PreviewMode } from './model';

const MODES: { value: PreviewMode; label: string }[] = [
  { value: 'desktop', label: 'Desktop' },
  { value: 'mobile', label: 'Mobile' },
];

/** The box's size in CSS pixels, followed as the page or the sheet resizes. */
function useBoxSize(): [RefObject<HTMLDivElement | null>, { w: number; h: number }] {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

/**
 * A page in a browser frame (plan FD-67): the staff preview route in a sandboxed `<iframe>`, laid out 1200 px wide and
 * scaled to fit, or 390 px wide for Mobile. The address bar is text: nothing here loads the live site.
 */
export function Preview({ page, host, initialMode = 'desktop', mode: controlled, onModeChange, rev = 0, bare }: {
  page: SitePageSummary;
  host: string | null;
  initialMode?: PreviewMode;
  /** the editor drives the width from its own header (plan FD-68); without it the preview keeps its own switch */
  mode?: PreviewMode;
  onModeChange?: (m: PreviewMode) => void;
  /** a number that changes after each save: the frame loads the draft again */
  rev?: number | string;
  /** no card, title or switch: the editor draws them */
  bare?: boolean;
}) {
  const [own, setOwn] = useState<PreviewMode>(initialMode);
  const mode = controlled ?? own;
  const setMode = (m: PreviewMode) => (onModeChange ?? setOwn)(m);
  const [box, size] = useBoxSize();
  const frame = previewFrame(page, mode);
  const scale = fitScale(size.w, frame.width);
  // The frame fills the box's height at its own scale, and scrolls inside.
  const height = size.h > 0 ? Math.round(size.h / scale) : undefined;

  return (
    <section className={`website-preview ${bare ? 'website-preview--bare' : ''}`} aria-label={`Preview of ${page.nav_label}`}>
      {!bare && (
        <div className="website-preview__bar">
          <div className="website-preview__text">
            <h2 className="website-preview__title">Preview · {page.nav_label}</h2>
            <span className="muted small">{publishedLine(page, serverNowMs())}</span>
          </div>
          <Segmented label="Preview width" value={mode} onChange={setMode} options={MODES} />
        </div>
      )}
      <div className={`website-browser website-browser--${mode}`}>
        <div className="website-browser__chrome" aria-hidden>
          <span className="website-browser__dots">
            <i />
            <i />
            <i />
          </span>
          <span className="website-browser__url">
            {host ?? ''}
            {page.path}
          </span>
        </div>
        <div className="website-browser__box" ref={box}>
          <iframe
            key={`${frame.src}#${rev}`}
            className="website-browser__frame"
            src={frame.src}
            sandbox={frame.sandbox}
            title={frame.title}
            referrerPolicy={frame.referrerPolicy}
            loading="lazy"
            style={{ width: frame.width, height, transform: scale === 1 ? undefined : `scale(${scale})` }}
          />
        </div>
      </div>
    </section>
  );
}
