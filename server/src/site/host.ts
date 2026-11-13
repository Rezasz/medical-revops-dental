// The two hosts in one process (FD-67, decision D1; PM consult 44 decision 3). A request is the site's when its raw Host
// header, lowercased with any :port removed, is siteHostOf(env); every other request is the app's: the app's host, an
// IP, localhost, an unknown name or no Host at all. Only the raw header is read, never req.hostname, X-Forwarded-Host
// or Forwarded: behind the proxy (trustProxy in production) req.hostname reads X-Forwarded-Host, which a client sets.
// One predicate, isSiteHost, decides for both guards: the router's `siteHost` constraint (the page routes match only
// on the site host) and app.ts's onRequest hook (a route's config.host must fit the host it was asked on).

import type { IncomingMessage } from 'node:http';
import type { Env } from '../env.js';

/** A route's config.host; a route that names none is the app's. */
export type RouteHost = 'app' | 'site' | 'both';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** which host the route answers on (FD-67); default 'app' */
    host?: RouteHost;
  }
}

/** SITE_HOST, else 'site.' + PUBLIC_URL's host name. Lowercase, no port. */
export function siteHostOf(env: Pick<Env, 'SITE_HOST' | 'PUBLIC_URL'>): string {
  return env.SITE_HOST ?? `site.${new URL(env.PUBLIC_URL).hostname.toLowerCase()}`;
}

/** The site's origin: PUBLIC_URL's scheme and port with the site's host. */
export function siteOrigin(env: Pick<Env, 'SITE_HOST' | 'PUBLIC_URL'>): string {
  const url = new URL(env.PUBLIC_URL);
  return `${url.protocol}//${siteHostOf(env)}${url.port ? `:${url.port}` : ''}`;
}

/** The Host header's name: lowercased, with a trailing :port removed. Null with no header. */
export function requestHost(raw: string | undefined): string | null {
  if (raw === undefined || raw === '') return null;
  const host = raw.toLowerCase();
  // A bracketed IPv6 literal keeps its colons; anything else loses a trailing :digits.
  return host.startsWith('[') ? host.replace(/^(\[[^\]]*\])(?::\d*)?$/, '$1') : host.replace(/:\d*$/, '');
}

/** Whether the raw Host header names the site. The one predicate both guards use. */
export function isSiteHost(raw: string | undefined, siteHost: string): boolean {
  return requestHost(raw) === siteHost;
}

/** A route's host, from its config: 'app' unless it says otherwise. */
export function routeHostOf(config: { host?: RouteHost } | undefined): RouteHost {
  const h = config?.host;
  return h === 'site' || h === 'both' ? h : 'app';
}

/**
 * The router's `siteHost` constraint: a route registered with `constraints: { siteHost: 'site' }` matches only when
 * isSiteHost holds for the request's raw Host header. Routes without it match on either host (the hook decides). Built
 * for Fastify's `constraints` option (find-my-way's strategy shape).
 */
export function siteHostConstraint(siteHost: string) {
  return {
    name: 'siteHost',
    mustMatchWhenDerived: false,
    storage() {
      const stores = new Map<string, unknown>();
      return {
        get: (value: string) => (stores.get(value) ?? null) as never,
        set: (value: string, store: unknown) => void stores.set(value, store),
      };
    },
    deriveConstraint(req: IncomingMessage): string {
      return isSiteHost(req.headers.host, siteHost) ? 'site' : 'app';
    },
    validate(value: unknown): void {
      if (value !== 'site') throw new TypeError("the siteHost constraint takes 'site' only");
    },
  };
}
