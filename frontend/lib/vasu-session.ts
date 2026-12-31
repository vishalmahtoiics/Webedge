import 'server-only';
import { cookies, headers } from 'next/headers';
import { secureForProto } from './cookie-security';

/**
 * A paired browser's device token.
 *
 * The browser is a device like the tablet: its token opens the assistant and
 * nothing else in the panel, and removing it in the panel ends it. It is
 * httpOnly, so page JavaScript never sees it. The live connection sends it by
 * itself: backend/src/assistant/live/browser-credential.ts reads this name.
 */
const TOKEN = 'we_v_dt';
const DEVICE = 'we_v_id';
const DAYS_90 = 90 * 24 * 60 * 60;

export type VasuSession = { token: string; deviceId: string };

export async function getVasuSession(): Promise<VasuSession | null> {
  const jar = await cookies();
  const token = jar.get(TOKEN)?.value;
  const deviceId = jar.get(DEVICE)?.value;
  return token && deviceId ? { token, deviceId } : null;
}

export async function setVasuSession(session: VasuSession): Promise<void> {
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  const options = {
    httpOnly: true,
    secure: secureForProto(requestHeaders.get('x-forwarded-proto')),
    sameSite: 'lax',
    path: '/',
    maxAge: DAYS_90,
  } as const;
  jar.set(TOKEN, session.token, options);
  jar.set(DEVICE, session.deviceId, options);
}

export async function clearVasuSession(): Promise<void> {
  const jar = await cookies();
  jar.delete(TOKEN);
  jar.delete(DEVICE);
}
