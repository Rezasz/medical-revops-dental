import { WifiOff } from 'lucide-react';
import { useOnline } from '../lib/useOnline';

const OFFLINE_TEXT = "You're offline. Nothing sends until you're back.";

/** Under the top bar while the browser reports no network; gone on reconnect. Workbox's shell is what keeps the app open. */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div className="offline-banner" role="status">
      <WifiOff size={16} aria-hidden />
      <span>{OFFLINE_TEXT}</span>
    </div>
  );
}
