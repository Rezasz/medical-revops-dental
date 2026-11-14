import type { Api, ApiRoute } from '@contracts';
import { noteServerTime } from './clock';

/** Request parts of a route (everything except the response type). */
export type ApiRequest<R extends ApiRoute> = Omit<Api[R], 'res'>;
export type ApiResponse<R extends ApiRoute> = Api[R]['res'];

type Args<R extends ApiRoute> = keyof ApiRequest<R> extends never ? [] : [ApiRequest<R>];

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    /** the parsed JSON body of the refusal, or null when it had none (a 409 field_unavailable lists its `fields`) */
    public readonly body: unknown = null,
  ) {
    super(message ?? code);
  }
}

/** Builds the URL for a route key: substitutes :params and appends defined query values. */
export function buildUrl(route: ApiRoute, req?: { params?: object; query?: object }): string {
  const path = route.slice(route.indexOf(' ') + 1);
  const params = (req?.params ?? {}) as Record<string, string | number>;
  const filled = path.replace(/:(\w+)/g, (_m, key: string) => {
    const value = params[key];
    if (value === undefined) throw new Error(`missing param ${key} for ${route}`);
    return encodeURIComponent(String(value));
  });
  const query = Object.entries((req?.query ?? {}) as Record<string, unknown>).filter(
    ([, v]) => v !== undefined && v !== null && v !== '',
  );
  if (query.length === 0) return filled;
  return `${filled}?${new URLSearchParams(query.map(([k, v]) => [k, String(v)])).toString()}`;
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

/** Called whenever the server answers 401 (session expired or signed out). */
export function onUnauthorized(fn: Listener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

const maintenanceListeners = new Set<Listener>();

/** Called whenever the server answers 503 `resetting`: the app is in maintenance while the demo resets (FD-87). */
export function onMaintenance(fn: Listener): () => void {
  maintenanceListeners.add(fn);
  return () => maintenanceListeners.delete(fn);
}

/**
 * Typed call: api('PATCH /api/patients/:id', { params: { id: '3' }, body: { email: 'a@example.com' } }).
 * Throws ApiError with the server's { error, message } on non-2xx.
 */
export async function api<R extends ApiRoute>(route: R, ...args: Args<R>): Promise<ApiResponse<R>> {
  const req = args[0] as { params?: object; query?: object; body?: unknown } | undefined;
  const method = route.slice(0, route.indexOf(' '));
  const hasBody = req?.body !== undefined;
  const res = await fetch(buildUrl(route, req), {
    method,
    credentials: 'same-origin',
    // No content-type without a body: the server rejects an empty JSON body.
    headers: hasBody ? { 'content-type': 'application/json' } : {},
    body: hasBody ? JSON.stringify(req?.body) : undefined,
  });
  // Before the status is looked at: a refusal carries the clock too.
  noteServerTime(res.headers.get('x-server-time'));
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = (data ?? {}) as { error?: string; message?: string };
    if (res.status === 401 && route !== 'GET /api/auth/me') unauthorizedListeners.forEach((fn) => fn());
    if (res.status === 503 && err.error === 'resetting') maintenanceListeners.forEach((fn) => fn());
    throw new ApiError(res.status, err.error ?? 'error', err.message, data);
  }
  return data as ApiResponse<R>;
}

/** A readable message for an error thrown by api(). */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message && err.message !== err.code ? err.message : err.code.replace(/_/g, ' ');
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}
