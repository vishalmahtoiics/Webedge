'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { apiAuthed, apiPublic, apiWithToken, type ApiResult } from '@/lib/api';
import { clearVasuSession, getVasuSession, setVasuSession } from '@/lib/vasu-session';
import type { ConversationRow, SavedMessage } from '@/lib/vasu/types';

export type SignInState = { error?: string; email?: string };
type Code = { code: string };
type Failed = { ok: false; message: string };

/**
 * Signs in to pair this browser, and keeps only the pairing.
 *
 * The staff session made on the way is ended before it reaches a cookie. This
 * page is for talking; it has no reason to leave the whole panel open on a
 * browser that may be a shared one.
 */
export async function signIn(_state: SignInState, form: FormData): Promise<SignInState> {
  const email = String(form.get('email') ?? '').trim();
  const password = String(form.get('password') ?? '');
  if (!email || !password) return { error: 'Enter your email address and password.', email };

  const session = await apiPublic<{ accessToken: string; refreshToken: string }>('/auth/admin/login', { body: { email, password } });
  if (!session.ok) return { error: session.error.message, email };

  const code = await apiWithToken<Code>(session.data.accessToken, '/admin/assistant/pairing-codes', { method: 'POST' });
  await apiPublic('/auth/logout', { body: { refreshToken: session.data.refreshToken } });
  return finish(code, email);
}

/** For someone already signed in to the panel in this browser. */
export async function continueAsStaff(): Promise<SignInState> {
  return finish(await apiAuthed<Code>('admin', '/admin/assistant/pairing-codes', { method: 'POST' }));
}

async function finish(code: ApiResult<Code>, email?: string): Promise<SignInState> {
  if (!code.ok) return { error: code.error.message, email };
  const name = browserName((await headers()).get('user-agent') ?? '');
  const paired = await apiPublic<{ deviceToken: string; deviceId: string }>('/assistant/pair', {
    body: { code: code.data.code, device: { name, model: 'Web browser' } },
  });
  if (!paired.ok) return { error: paired.error.message, email };
  await setVasuSession({ token: paired.data.deviceToken, deviceId: paired.data.deviceId });
  redirect('/vasu/talk');
}

/** Removes this browser from the paired devices, then forgets its token. */
export async function signOut(): Promise<Failed> {
  const session = await getVasuSession();
  if (session) {
    const result = await apiWithToken(session.token, `/assistant/devices/${encodeURIComponent(session.deviceId)}`, { method: 'DELETE' });
    // Already removed in the panel is as good as removed now.
    if (!result.ok && !['UNAUTHENTICATED', 'RESOURCE_NOT_FOUND'].includes(result.error.code)) {
      return { ok: false, message: result.error.message };
    }
  }
  await clearVasuSession();
  redirect('/vasu');
}

/** Whether a connection that would not open was refused, or just failed. */
export async function isSignedOut(): Promise<boolean> {
  const result = await call('/assistant/config');
  return !result.ok && result.error.code === 'UNAUTHENTICATED';
}

export async function listConversations(search: string): Promise<{ ok: true; items: ConversationRow[] } | Failed> {
  const query = new URLSearchParams({ kind: 'CHAT', take: '50', ...(search ? { search: search.slice(0, 120) } : {}) });
  const result = await call<{ items: ConversationRow[] }>(`/assistant/conversations?${query}`);
  return result.ok ? { ok: true, items: result.data.items } : failed(result);
}

export async function readConversation(id: string): Promise<{ ok: true; messages: SavedMessage[] } | Failed> {
  const result = await call<{ messages: SavedMessage[] }>(`/assistant/conversations/${encodeURIComponent(id)}?take=200`);
  return result.ok ? { ok: true, messages: result.data.messages } : failed(result);
}

export async function deleteConversation(id: string): Promise<{ ok: true } | Failed> {
  const result = await call(`/assistant/conversations/${encodeURIComponent(id)}`, 'DELETE');
  return result.ok ? { ok: true } : failed(result);
}

export async function choosePersona(personaId: string): Promise<{ ok: true } | Failed> {
  const result = await call('/assistant/profile', 'PATCH', { personaId });
  return result.ok ? { ok: true } : failed(result);
}

async function call<T>(path: string, method?: string, body?: unknown): Promise<ApiResult<T>> {
  const session = await getVasuSession();
  if (!session) return { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.', requestId: 'local' } };
  return apiWithToken<T>(session.token, path, { method, body });
}

const failed = (result: Extract<ApiResult<unknown>, { ok: false }>): Failed => ({ ok: false, message: result.error.message });

/** "Chrome on Windows": how it is told apart in the panel, and by name when talking. */
function browserName(agent: string): string {
  const find = (names: Array<[RegExp, string]>) => names.find(([pattern]) => pattern.test(agent))?.[1];
  const browser = find([[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
  const system = find([[/Android/, 'Android'], [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'], [/CrOS/, 'ChromeOS'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux']]);
  return [browser ?? 'Browser', system].filter(Boolean).join(' on ');
}
