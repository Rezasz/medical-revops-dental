import type { PatternSettings } from '@contracts';
import { createContext } from 'react';

/**
 * Set by the pattern settings form around the pattern's own Diagram: the workflow it is given then carries the form's
 * unsaved values, and `saved` is what is stored, so a diagram can say what is unsaved and leave out what belongs to the
 * workflow's own page (a report's list of days). Null everywhere else.
 */
export const DraftPreviewContext = createContext<{ saved: PatternSettings } | null>(null);
