import type { PlaygroundChannel, TurnOutcome, TurnStep } from '@contracts';
import {
  CheckCheck,
  DoorClosed,
  Globe,
  Mail,
  MessageCircle,
  MessageSquare,
  MessageSquareText,
  Phone,
  Reply,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Tags,
  TriangleAlert,
  UserCheck,
  UserRoundPlus,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { Tone } from '../../lib/format';

/** Each trace step's label and icon, in the order a turn usually runs them. */
export const STEP_LABELS: Record<TurnStep['kind'], { label: string; icon: LucideIcon }> = {
  identified: { label: 'Identified', icon: UserCheck },
  guard_in: { label: 'Guardrail in', icon: ShieldAlert },
  responder: { label: 'Responder', icon: Reply },
  classified: { label: 'Classified', icon: Tags },
  policy: { label: 'Policy', icon: Scale },
  action: { label: 'Action', icon: Wrench },
  completion: { label: 'Completion', icon: CheckCheck },
  reply: { label: 'Reply', icon: MessageSquareText },
  guard_out: { label: 'Guardrail out', icon: ShieldCheck },
  gate: { label: 'Gate', icon: DoorClosed },
  handoff: { label: 'Handoff', icon: UserRoundPlus },
  error: { label: 'Error', icon: TriangleAlert },
};

export const OUTCOME_LABELS: Record<TurnOutcome, { label: string; tone: Tone }> = {
  replied: { label: 'Replied', tone: 'green' },
  drafted: { label: 'Drafted for staff', tone: 'teal' },
  handed_off: { label: 'Handed off', tone: 'orange' },
  blocked: { label: 'Blocked', tone: 'red' },
  skipped: { label: 'No reply', tone: 'muted' },
  failed: { label: 'Failed', tone: 'red' },
  opted_out: { label: 'Opted out', tone: 'plum' },
};

/** The channel control, in the contract's order. */
export const CHANNEL_OPTIONS: { value: PlaygroundChannel; label: string; icon: LucideIcon }[] = [
  { value: 'sms', label: 'SMS', icon: MessageSquare },
  { value: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { value: 'email', label: 'Email', icon: Mail },
  { value: 'webchat', label: 'Website chat', icon: Globe },
  { value: 'voice', label: 'Call', icon: Phone },
];
