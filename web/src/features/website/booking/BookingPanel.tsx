import { useCallback } from 'react';
import { useSession } from '../../../app/session';
import { usePolling } from '../../../lib/usePolling';
import { Notice, Spinner } from '../../../ui';
import type { SitePages } from '../api';
import { bookingClient, type BookingClient } from './api';
import { EmbedCard } from './EmbedCard';
import { FormsCard } from './FormsCard';
import { canWrite } from './model';
import { Submissions } from './Submissions';
import { TypesCard } from './TypesCard';
import './booking.css';

const SETTINGS_MS = 60_000;
const SUBMISSIONS_MS = 30_000;

/**
 * The Website page's "Booking & forms" tab (plan FD-69, spec §6.9): left, Online booking (the visit types and the
 * embed); right, Lead-capture forms and the latest submissions. Every signed-in user reads; the write controls show to
 * those the server lets write (model.ts canWrite). Below 768px the two cards stack.
 */
export function BookingPanel({ client = bookingClient }: { site?: SitePages; client?: BookingClient }) {
  const { me } = useSession();
  const write = canWrite(me?.user ?? null);
  const settings = usePolling(useCallback(() => client.settings(), [client]), [], SETTINGS_MS);
  const forms = usePolling(useCallback(() => client.forms(), [client]), [], SETTINGS_MS);
  const submissions = usePolling(useCallback(() => client.submissions(), [client]), [], SUBMISSIONS_MS);

  return (
    <div className="booking">
      <section className="booking-card" aria-label="Online booking">
        {settings.data === null ? (
          settings.error !== null ? <Notice tone="error">Online booking could not load.</Notice> : <Spinner />
        ) : (
          <>
            <TypesCard settings={settings.data} write={write} client={client} onSaved={settings.refresh} />
            <EmbedCard settings={settings.data} write={write} client={client} onSaved={settings.refresh} />
          </>
        )}
      </section>
      <section className="booking-card" aria-label="Lead-capture forms">
        {forms.data === null ? (
          forms.error !== null ? <Notice tone="error">The forms could not load.</Notice> : <Spinner />
        ) : (
          <FormsCard forms={forms.data} write={write} client={client} onChanged={forms.refresh} />
        )}
        {submissions.data === null ? (
          submissions.error !== null ? <Notice tone="error">The latest submissions could not load.</Notice> : <Spinner />
        ) : (
          <Submissions submissions={submissions.data} />
        )}
      </section>
    </div>
  );
}
