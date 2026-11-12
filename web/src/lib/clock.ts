// The server's clock as the web sees it (FD-58). Demo time moves the practice clock, so "now" for a countdown or
// "today" is the server's, learned from the x-server-time header on every API answer, not the browser's.
let offsetMs = 0;

/** Keeps the gap between the server's time and this browser's, from one response's header. A missing or bad header changes nothing. */
export function noteServerTime(header: string | null, clientNowMs: number = Date.now()): void {
  if (!header) return;
  const server = Date.parse(header);
  if (Number.isNaN(server)) return;
  offsetMs = server - clientNowMs;
}

/** The server's now, in epoch milliseconds: the browser's clock plus the last gap. */
export function serverNowMs(clientNowMs: number = Date.now()): number {
  return clientNowMs + offsetMs;
}

/** The server's now as a Date: the default "now" of every helper that compares a time the server wrote. */
export function serverNow(clientNowMs: number = Date.now()): Date {
  return new Date(serverNowMs(clientNowMs));
}

/** Forgets the gap (sign-out, tests). */
export function resetServerTime(): void {
  offsetMs = 0;
}
