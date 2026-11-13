import type { ComponentType } from 'react';
import type { NavRole } from '../../app/nav';
import { SeoActions, SeoCompact, SeoTab } from '../visibility/SeoTab';
import { AdsActions, AdsTab } from './ads/AdsTab';
import { AdsCompactCard } from './ads/AdsCompact';
import { ChatActions, LiveChatTab } from './chat/LiveChatTab';
import { ChatCompact } from './chat/ChatCompact';
import { SmsCompact } from './sms/SmsCompact';
import { SmsActions, SmsTab } from './sms/SmsTab';

/**
 * A tab of the Campaigns page (`/campaigns/:tab`). The page shows them sorted by `order` for the viewer's role: SMS 1 and
 * Live chat 2 (FD-72), Paid ads 3 (FD-73), SEO·GEO·AEO·AIO 4 (FD-74). On a phone each tab is a card of its `Compact`.
 */
export interface CampaignTab {
  key: string;
  label: string;
  order: number;
  /** omitted: both roles */
  roles?: readonly NavRole[];
  Panel: ComponentType;
  /** header buttons: on the right of the title, and beneath it on a phone */
  Actions?: ComponentType;
  /** the phone overview card; without one the card is the label and Open */
  Compact?: ComponentType;
}

// One tab per line, trailing commas: this list merges with git's union driver. FD-72 adds SMS (1) and Live chat (2),
// FD-73 Paid ads (3).
export const CAMPAIGN_TABS: readonly CampaignTab[] = [
  { key: 'sms', label: 'SMS', order: 1, Panel: SmsTab, Actions: SmsActions, Compact: SmsCompact },
  { key: 'live_chat', label: 'Live chat', order: 2, Panel: LiveChatTab, Actions: ChatActions, Compact: ChatCompact },
  { key: 'seo', label: 'SEO·GEO·AEO·AIO', order: 4, Panel: SeoTab, Actions: SeoActions, Compact: SeoCompact },
  { key: 'paid_ads', label: 'Paid ads', order: 3, Panel: AdsTab, Actions: AdsActions, Compact: AdsCompactCard },
];
