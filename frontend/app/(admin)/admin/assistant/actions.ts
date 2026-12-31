'use server';

import { revalidatePath } from 'next/cache';
import { apiAuthed } from '@/lib/api';
import type { ActionResult, CredentialKind, Persona, Voice } from '@/lib/assistant-types';

const PAGE = '/admin/assistant';

/** A write: refreshes the page on success, and says why on failure. */
async function write(path: string, method: string, body?: unknown): Promise<ActionResult> {
  const result = await apiAuthed('admin', path, { method, body });
  if (!result.ok) return { ok: false, message: result.error.message };
  revalidatePath(PAGE, 'layout');
  return { ok: true };
}

export async function saveSettings(change: Record<string, unknown>): Promise<ActionResult> {
  return write('/admin/assistant/settings', 'PATCH', change);
}

/** The key crosses the network once and is never returned or revalidated. */
export async function saveKey(input: { kind: CredentialKind; token: string; baseUrl?: string }): Promise<ActionResult> {
  return write('/admin/assistant/credentials', 'PUT', input);
}

export async function removeKey(kind: CredentialKind): Promise<ActionResult> {
  return write(`/admin/assistant/credentials/${encodeURIComponent(kind)}`, 'DELETE');
}

export async function testAssistant(): Promise<ActionResult<{ reply: string; model: string }>> {
  const result = await apiAuthed<{ reply: string; model: string }>('admin', '/admin/assistant/test', { method: 'POST' });
  if (!result.ok) return { ok: false, message: result.error.message };
  revalidatePath(PAGE);
  return { ok: true, data: result.data };
}

export async function loadVoices(): Promise<ActionResult<Voice[]>> {
  const result = await apiAuthed<Voice[]>('admin', '/admin/assistant/voices');
  return result.ok ? { ok: true, data: result.data } : { ok: false, message: result.error.message };
}

export async function savePersona(id: string | null, input: Omit<Persona, 'id'>): Promise<ActionResult> {
  return id
    ? write(`/admin/assistant/personalities/${encodeURIComponent(id)}`, 'PUT', input)
    : write('/admin/assistant/personalities', 'POST', input);
}

export async function deletePersona(id: string): Promise<ActionResult> {
  return write(`/admin/assistant/personalities/${encodeURIComponent(id)}`, 'DELETE');
}

export async function createPairingCode(): Promise<ActionResult<{ code: string; expiresAt: string }>> {
  const result = await apiAuthed<{ code: string; expiresAt: string }>('admin', '/admin/assistant/pairing-codes', { method: 'POST' });
  return result.ok ? { ok: true, data: result.data } : { ok: false, message: result.error.message };
}

export async function removeDevice(id: string): Promise<ActionResult> {
  return write(`/admin/assistant/devices/${encodeURIComponent(id)}`, 'DELETE');
}

export async function deleteConversation(id: string): Promise<ActionResult> {
  return write(`/assistant/conversations/${encodeURIComponent(id)}`, 'DELETE');
}

export async function deleteMemory(id: string): Promise<ActionResult> {
  return write(`/assistant/memories/${encodeURIComponent(id)}`, 'DELETE');
}
