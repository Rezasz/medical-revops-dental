export interface QuickAction {
  key: string;
  label: string;
  /** where it goes; null while it is not available */
  to: string | null;
  /** why it is disabled; null when it is not */
  disabled: string | null;
}

// The phone's quick actions, one per line: FD-59 adds Text the waitlist and Ask the assistant (git merges this file with
// the union driver).
export const QUICK_ACTIONS: readonly QuickAction[] = [
  { key: 'approve_content', label: 'Approve content', to: '/workflows/content_approval', disabled: null },
  { key: 'reply_reviews', label: 'Reply to reviews', to: '/reputation?filter=needs_reply', disabled: null },
  { key: 'ask_assistant', label: 'Ask the assistant', to: '/assistant', disabled: null },
  { key: 'text_waitlist', label: 'Text the waitlist', to: '/assistant', disabled: null },
];
