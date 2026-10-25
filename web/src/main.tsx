import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { navigate } from './app/router';
import { watchForUpdates } from './lib/update';
import './styles.css';

// A tapped notification asks an open window to show its lead (public/push-sw.js).
navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; path?: unknown }>) => {
  if (e.data?.type === 'open' && typeof e.data.path === 'string' && /^\/(?!\/)/.test(e.data.path)) navigate(e.data.path);
});

watchForUpdates();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
