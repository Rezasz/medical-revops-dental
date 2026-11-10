// The mock email provider's adapter (FD-13's API, spec §6.3). The provider's id (`eml_…`) is the message's provider
// id, since the status events carry it; the RFC Message-ID it also returns is the patient's mail client's business.

import { EmailSendRequest, EmailSendResponse } from '../integrations/contracts/mockProvider.js';
import { postToMockProvider, type MockProviderOptions } from './mockSms.js';
import type { ChannelProvider } from './types.js';

export function createMockEmailProvider(o: MockProviderOptions): ChannelProvider {
  return {
    channel: 'email',
    integrationId: o.integrationId,
    from: o.from,
    async send(to, content, opts, signal) {
      // An email without a subject is refused by the contract below, before any request.
      const body = {
        from: o.from,
        to,
        subject: content.subject ?? '',
        text: content.body,
        ...(opts?.in_reply_to ? { in_reply_to: opts.in_reply_to } : {}),
        ...(opts?.references && opts.references.length > 0 ? { references: [...opts.references] } : {}),
        ...(opts?.client_ref !== undefined ? { client_ref: opts.client_ref } : {}),
      };
      const answer = await postToMockProvider(o, 'email', { path: '/email/v1/messages', body, schema: EmailSendRequest }, EmailSendResponse, signal);
      o.log.info({ integration_id: o.integrationId, channel: 'email', provider_message_id: answer.id }, 'channel send accepted');
      return { provider_message_id: answer.id };
    },
  };
}
