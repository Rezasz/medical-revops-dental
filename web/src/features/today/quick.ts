export interface QuickAction {
  key: string;
  label: string;
  /** one line under the label, muted */
  sub: string;
  /** where it goes; null while it is not available */
  to: string | null;
  /** why it is disabled; null when it is not */
  disabled: string | null;
}

// The phone's quick actions, one per line: FD-59 adds Text the waitlist and Ask the assistant (git merges this file with
// the union driver).
export const QUICK_ACTIONS: readonly QuickAction[] = [
  { key: 'approve_content', label: 'Approve content', sub: 'Posts waiting for your OK', to: '/content?status=in_review', disabled: null },
  { key: 'reply_reviews', label: 'Reply to reviews', sub: 'Answer what came in', to: '/reputation?filter=needs_reply', disabled: null },
  { key: 'ask_assistant', label: 'Ask the assistant', sub: 'Anything about today', to: '/assistant', disabled: null },
  { key: 'text_waitlist', label: 'Text the waitlist', sub: 'Fill an open slot', to: '/assistant', disabled: null },
];
