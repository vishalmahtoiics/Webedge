import type { IncomingHttpHeaders } from 'node:http';

/** Set by the Vasu website: frontend/lib/vasu-session.ts. */
export const BROWSER_TOKEN_COOKIE = 'we_v_dt';

/**
 * The device token on a live connection request, or null.
 *
 * An app sends an Authorization header. A browser cannot put one on a
 * WebSocket, so a paired browser sends its httpOnly cookie instead.
 *
 * A browser attaches cookies to a socket whichever page opened it, and sockets
 * are exempt from CORS. So the cookie counts only when the page that opened the
 * socket is on the host that was asked; otherwise any website the owner visits
 * could talk to their assistant as them. A page cannot choose its `Origin`, and
 * a request without one did not come from a page and has no business using a
 * cookie.
 */
export function deviceTokenFrom(headers: IncomingHttpHeaders): string | null {
  const authorization = headers.authorization;
  if (authorization !== undefined) return /^Bearer (\S+)$/.exec(authorization)?.[1] ?? null;

  if (!sameHost(headers)) return null;
  for (const part of (headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=', 2);
    if (name === BROWSER_TOKEN_COOKIE && value) return value;
  }
  return null;
}

function sameHost(headers: IncomingHttpHeaders): boolean {
  // The portal forwards to this process, so `Host` names the loopback address
  // and the host the browser asked for is in X-Forwarded-Host.
  const forwarded = headers['x-forwarded-host'];
  const host = (typeof forwarded === 'string' ? forwarded.split(',')[0]!.trim() : headers.host)?.toLowerCase();
  if (!host || !headers.origin) return false;
  try {
    const origin = new URL(headers.origin);
    // `URL` drops a default port that a proxy may have left on the host.
    return origin.host === new URL(`${origin.protocol}//${host}`).host;
  } catch {
    return false;
  }
}
