import type { Metadata } from 'next';
import { apiWithToken } from '@/lib/api';
import { getSession } from '@/lib/session';
import { getVasuSession } from '@/lib/vasu-session';
import type { DeviceConfig } from '@/lib/vasu/types';
import { SignIn } from '@/components/vasu/sign-in';
import { Talk } from '@/components/vasu/talk';

export const metadata: Metadata = { title: 'Talk to Vasu', robots: { index: false } };

export default async function TalkPage() {
  const session = await getVasuSession();
  const config = session ? await apiWithToken<DeviceConfig>(session.token, '/assistant/config') : null;
  if (config?.ok) return <Talk initial={config.data} />;

  // Signing in again would not help a server that is not answering.
  if (config && config.error.code !== 'UNAUTHENTICATED') {
    return (
      <main className="v-signin">
        <h1>Not available right now</h1>
        <p role="alert">{config.error.message}</p>
        <a className="v-button" href="/vasu/talk">Try again</a>
      </main>
    );
  }
  const staff = await getSession('admin');
  return <SignIn staff={Boolean(staff.accessToken ?? staff.refreshToken)} />;
}
