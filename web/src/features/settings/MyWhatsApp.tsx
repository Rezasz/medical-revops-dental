import type { WaMeResponse } from '@contracts';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Notice, Spinner, Tag, useAction } from '../../ui';
import './settings.css';
import { POLL_MS, shouldPoll, waView } from './waState';

/** The signed-in user's own WhatsApp link: QR while waiting, Linked as … once scanned. */
export function MyWhatsApp({ role }: { role: 'admin' | 'agent' }) {
  const [me, setMe] = useState<WaMeResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);

  const status = me?.status ?? null;
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const next = await api('GET /api/whatsapp/me');
        if (alive) {
          setMe(next);
          setLoadError(null);
        }
      } catch (err) {
        if (alive) setLoadError(errorMessage(err));
      }
    };
    // First load always; afterwards only while a QR is waiting to be scanned (the QR rotates server-side).
    if (status === null) void load();
    if (status === null || !shouldPoll(status)) return () => void (alive = false);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [status]);

  const link = useAction(async () => setMe(await api('POST /api/whatsapp/me/link')));
  const unlink = useAction(async () => {
    setMe(await api('POST /api/whatsapp/me/unlink'));
    setConfirmUnlink(false);
  });

  const screen = me ? waView(me) : null;
  const pill =
    screen === 'linked' ? <Tag tone="green">WhatsApp linked</Tag>
    : screen === 'qr' ? <Tag tone="orange">Waiting for scan</Tag>
    : screen === 'link' ? <Tag tone="orange">WhatsApp not linked</Tag>
    : screen ? <Tag tone="orange">{screen === 'mismatch' ? 'Wrong number' : 'Logged out'}</Tag>
    : null;
  return (
    <Card title="My WhatsApp" action={pill}>
      <div className="stack">
        {loadError && <Notice tone="error">{loadError}</Notice>}
        {!me && !loadError && <Spinner />}

        {me && screen === 'link' && (
          <>
            <p style={{ margin: 0 }}>Not linked yet.</p>
            <div>
              <Button busy={link.busy} onClick={() => void link.run()}>
                Link WhatsApp
              </Button>
            </div>
          </>
        )}

        {me && screen === 'qr' && (
          <>
            {me.qr_data_url ? (
              <div className="wa-qr-frame">
                <div className="wa-qr-box">
                  <img className="wa-qr" src={me.qr_data_url} alt="WhatsApp link QR code" width={240} height={240} />
                  {/* The QR carries error correction; the crest covers under 20% of its width. */}
                  <span className="wa-qr-crest" aria-hidden>
                    <img src="/crest.png" alt="" />
                  </span>
                </div>
              </div>
            ) : (
              <Spinner />
            )}
            <p className="wa-status">Waiting for scan</p>
            <ol className="wa-steps">
              <li>Open WhatsApp on your phone</li>
              <li>Settings, then Linked devices</li>
              <li>Link a device, then scan this code</li>
            </ol>
            <span className="muted small">The code refreshes by itself. This page updates once you scan.</span>
          </>
        )}

        {me && (screen === 'linked' || screen === 'mismatch') && (
          <>
            <div className="row">
              <strong className="spacer">Linked as {me.linked_number}</strong>
            </div>
            {screen === 'mismatch' && (
              <Notice tone="warn">
                This WhatsApp is {me.linked_number}, expected {me.expected_number}. Unlink and scan with the right phone.
              </Notice>
            )}
            {confirmUnlink ? (
              <Notice tone="warn">
                <div className="stack">
                  <span>Unlink this WhatsApp? {role === 'admin' ? 'The AI stops answering leads until it is linked again.' : 'Your chats stop being recorded.'}</span>
                  <div className="btn-row">
                    <Button variant="danger" busy={unlink.busy} onClick={() => void unlink.run()}>
                      Yes, unlink
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirmUnlink(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              </Notice>
            ) : (
              <div>
                <Button variant="secondary" onClick={() => setConfirmUnlink(true)}>
                  Unlink
                </Button>
              </div>
            )}
          </>
        )}

        {me && screen === 'relink' && (
          <>
            <Notice tone="warn">WhatsApp logged this device out. Link it again to carry on.</Notice>
            <div>
              <Button busy={link.busy} onClick={() => void link.run()}>
                Relink
              </Button>
            </div>
          </>
        )}

        {role === 'agent' && (
          <p className="muted small" style={{ margin: 0 }}>
            Read-only: the app only records your chats with the leads assigned to you. It never sends from your number.
          </p>
        )}
        {link.error && <Notice tone="error">{link.error}</Notice>}
        {unlink.error && <Notice tone="error">{unlink.error}</Notice>}
      </div>
    </Card>
  );
}
