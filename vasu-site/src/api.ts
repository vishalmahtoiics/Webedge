import type { ConversationRow, DeviceConfig, Incoming, SavedMessage } from './types';

export type Failed = { ok: false; code: string; message: string };
export type Result<T> = { ok: true; data: T } | Failed;

const OFFLINE: Failed = { ok: false, code: 'OFFLINE', message: "Vasu couldn't be reached. Check your connection and try again." };

/**
 * Everything goes to this site's own api.php, which holds the device token.
 * The extra header is what another website cannot send on this person's behalf.
 */
function request(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`/api${path}`, {
    method,
    headers: { 'X-Vasu': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function failure(response: Response): Promise<Failed> {
  const body = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  return {
    ok: false,
    code: response.status === 401 ? 'UNAUTHENTICATED' : (body?.error?.code ?? 'FAILED'),
    message: body?.error?.message ?? 'That didn’t work. Please try again.',
  };
}

async function call<T>(method: string, path: string, body?: unknown): Promise<Result<T>> {
  try {
    const response = await request(method, path, body);
    if (!response.ok) return await failure(response);
    return { ok: true, data: (response.status === 204 ? null : await response.json()) as T };
  } catch {
    return OFFLINE;
  }
}

export const signIn = (email: string, password: string) => call('POST', '/login', { email, password });
export const signOut = () => call('POST', '/logout');
export const getConfig = () => call<DeviceConfig>('GET', '/config');
export const poll = (after: string | null) =>
  call<{ events: Incoming[]; cursor: string }>('GET', `/poll${after === null ? '' : `?after=${encodeURIComponent(after)}`}`);
export const listConversations = (search: string) =>
  call<{ items: ConversationRow[] }>('GET', `/conversations?${new URLSearchParams({ kind: 'CHAT', take: '50', ...(search ? { search: search.slice(0, 120) } : {}) })}`);
export const readConversation = (id: string) => call<{ messages: SavedMessage[] }>('GET', `/conversations/${encodeURIComponent(id)}?take=200`);
export const deleteConversation = (id: string) => call('DELETE', `/conversations/${encodeURIComponent(id)}`);
export const choosePersona = (personaId: string) => call('PATCH', '/profile', { personaId });

/** One sentence as audio, or null when the panel has no voice service. */
export async function speech(text: string): Promise<ArrayBuffer | null> {
  const response = await request('POST', '/speech', { text });
  return response.ok ? response.arrayBuffer() : null;
}

/** Sends one message, and hands over each answer line as it arrives. */
export async function live(message: Record<string, unknown>, receive: (line: Incoming) => void): Promise<Result<null>> {
  try {
    const response = await request('POST', '/live', message);
    if (!response.ok) return await failure(response);
    if (!response.body) return { ok: true, data: null };
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      const lines = (rest + (value ?? '')).split('\n');
      rest = done ? '' : lines.pop()!;
      for (const line of lines) if (line.trim()) receive(JSON.parse(line) as Incoming);
      if (done) return { ok: true, data: null };
    }
  } catch {
    return OFFLINE;
  }
}
