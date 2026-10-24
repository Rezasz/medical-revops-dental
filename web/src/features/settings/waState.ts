import type { WaSessionStatus } from '@contracts';

export const POLL_MS = 2000;

/** Only the wait for a QR scan changes on its own; every other state changes by a button press. */
export const shouldPoll = (status: WaSessionStatus): boolean => status === 'waiting_qr';

export type WaScreen = 'link' | 'qr' | 'linked' | 'mismatch' | 'relink';

export function waView(me: { status: WaSessionStatus; mismatch: boolean }): WaScreen {
  switch (me.status) {
    case 'unlinked':
      return 'link';
    case 'waiting_qr':
      return 'qr';
    case 'linked':
      return me.mismatch ? 'mismatch' : 'linked';
    case 'logged_out':
      return 'relink';
  }
}
