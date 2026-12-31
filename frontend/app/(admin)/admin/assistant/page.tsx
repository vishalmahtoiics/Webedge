import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiAuthed, type ApiResult } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import type { AssistantDevice, AssistantOverview } from '@/lib/assistant-types';
import { AdminShell } from '@/components/admin-shell';
import {
  CapabilitiesPanel, ConfirmButton, DefaultPersonaButton, InstructionsForm, KeysPanel, ModelForm, PairDevice,
  PersonaForm, StatusControls, VoiceForm,
} from '@/components/assistant-forms';
import { deleteMemory, deletePersona, removeDevice } from './actions';

const TABS = [
  ['devices', 'Devices'],
  ['model', 'Model and keys'],
  ['voice', 'Voice and personality'],
  ['abilities', 'Abilities'],
  ['conversations', 'Conversations'],
  ['usage', 'Usage'],
] as const;
type Tab = (typeof TABS)[number][0];

const card = 'rounded-xl border border-line bg-white p-5';

export default async function AssistantPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const one = (name: string) => (typeof params[name] === 'string' ? (params[name] as string) : undefined);
  const tab: Tab = TABS.find(([key]) => key === one('tab'))?.[0] ?? 'devices';

  const overview = await apiAuthed<AssistantOverview>('admin', '/admin/assistant');
  if (!overview.ok && overview.error.code === 'UNAUTHENTICATED') redirect('/admin/login');

  return (
    <AdminShell title="AI Assistant" description="Your voice assistant: how it thinks, how it sounds, and what it may do on your devices.">
      {!overview.ok ? (
        <p className="text-sm text-ink-muted">{overview.error.message}</p>
      ) : (
        <div className="flex flex-col gap-6">
          <nav aria-label="Assistant sections" className="flex gap-1 overflow-x-auto border-b border-line">
            {TABS.map(([key, name]) => (
              <Link
                key={key} href={`/admin/assistant?tab=${key}`} aria-current={key === tab ? 'page' : undefined}
                className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm ${key === tab ? 'border-ink font-medium' : 'border-transparent text-ink-muted hover:text-ink'}`}
              >
                {name}
              </Link>
            ))}
          </nav>
          {tab === 'devices' ? <DevicesTab overview={overview.data} /> : null}
          {tab === 'model' ? <><ModelForm settings={overview.data.settings} /><KeysPanel credentials={overview.data.credentials} /></> : null}
          {tab === 'voice' ? <VoiceTab overview={overview.data} /> : null}
          {tab === 'abilities' ? <CapabilitiesPanel capabilities={overview.data.capabilities} /> : null}
          {tab === 'conversations' ? <ConversationsTab search={one('q')} page={Number(one('page')) || 1} /> : null}
          {tab === 'usage' ? <UsageTab days={Number(one('days')) === 7 ? 7 : 30} /> : null}
        </div>
      )}
    </AdminShell>
  );
}

function Failed({ result }: { result: ApiResult<unknown> }) {
  return result.ok ? null : <p className="text-sm text-ink-muted">{result.error.message}</p>;
}

async function DevicesTab({ overview }: { overview: AssistantOverview }) {
  const { settings, credentials } = overview;
  const ready = credentials.some((c) => c.kind === settings.llmProvider);
  const devices = await apiAuthed<AssistantDevice[]>('admin', '/admin/assistant/devices');

  return (
    <>
      <section className={`${card} flex flex-col gap-3`}>
        <h2 className="text-base font-semibold">
          {!settings.enabled ? 'Switched off' : ready ? `${settings.assistantName} is on` : 'Needs an AI key'}
        </h2>
        {settings.enabled && !ready ? (
          <p className="text-sm text-ink-muted">
            It can’t answer until you <Link className="underline" href="/admin/assistant?tab=model">add an AI key</Link>.
          </p>
        ) : null}
        <StatusControls enabled={settings.enabled} ready={ready} />
      </section>
      <PairDevice />
      <section className={card}>
        <h2 className="text-base font-semibold">Paired devices</h2>
        <Failed result={devices} />
        {devices.ok && devices.data.length === 0 ? <p className="mt-2 text-sm text-ink-muted">None yet.</p> : null}
        {devices.ok ? (
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {devices.data.map((d) => {
              const missing = Object.entries(d.permissions).filter(([, granted]) => !granted).map(([name]) => name.replace(/_/g, ' '));
              return (
                <li key={d.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="text-sm">
                    <p className="font-medium">
                      {d.name}{' '}
                      <span className={d.online ? 'text-state-success' : 'font-normal text-ink-muted'}>
                        · {d.online ? 'Connected' : d.lastSeenAt ? `Last seen ${formatRelative(d.lastSeenAt)}` : 'Never connected'}
                      </span>
                    </p>
                    <p className="text-ink-muted">
                      {[d.model, d.osVersion && `Android ${d.osVersion}`, d.appVersion && `app ${d.appVersion}`, d.ownerEmail].filter(Boolean).join(' · ')}
                    </p>
                    {/* Android grants these on the device; the panel can only report them. */}
                    {missing.length > 0 ? <p className="text-ink-muted">Not allowed on the device: {missing.join(', ')}</p> : null}
                  </div>
                  <ConfirmButton label="Remove" question={`Remove ${d.name}?`} action={removeDevice.bind(null, d.id)} />
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
    </>
  );
}

function VoiceTab({ overview }: { overview: AssistantOverview }) {
  const hasVoiceKey = overview.credentials.some((c) => c.kind === 'ELEVENLABS');
  return (
    <>
      <VoiceForm settings={overview.settings} hasVoiceKey={hasVoiceKey} />
      <section className={card}>
        <h2 className="text-base font-semibold">Personalities</h2>
        <ul className="mt-3 flex flex-col divide-y divide-line">
          {overview.personas.map((p) => {
            const isDefault = p.id === overview.settings.defaultPersonaId;
            return (
              <li key={p.id} className="flex flex-col gap-3 py-4">
                <div className="text-sm">
                  <p className="font-medium">
                    {p.name}
                    {isDefault ? <span className="font-normal text-ink-muted"> · Default</span> : null}
                    {p.isActive ? null : <span className="font-normal text-ink-muted"> · Hidden on devices</span>}
                  </p>
                  <p className="text-ink-muted">{p.description}</p>
                  <p className="text-ink-muted">{p.voiceId ? 'ElevenLabs voice chosen' : 'Device voice'}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {isDefault ? null : <DefaultPersonaButton id={p.id} />}
                  <PersonaForm persona={p} canPickVoice={hasVoiceKey} />
                  {isDefault ? null : <ConfirmButton label="Delete" question={`Delete ${p.name}?`} action={deletePersona.bind(null, p.id)} />}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-2"><PersonaForm persona={null} canPickVoice={hasVoiceKey} /></div>
      </section>
      <InstructionsForm value={overview.settings.systemPrompt} />
    </>
  );
}

type ConversationRow = { id: string; kind: 'CHAT' | 'NEARBY'; title: string; summary: string | null; deviceName: string | null; messageCount: number; lastMessageAt: string };
const PAGE_SIZE = 30;

async function ConversationsTab({ search, page }: { search?: string; page: number }) {
  const query = new URLSearchParams({ skip: String((Math.max(page, 1) - 1) * PAGE_SIZE), take: String(PAGE_SIZE), ...(search ? { search } : {}) });
  const [list, memories] = await Promise.all([
    apiAuthed<{ total: number; items: ConversationRow[] }>('admin', `/assistant/conversations?${query}`),
    apiAuthed<Array<{ id: string; content: string }>>('admin', '/assistant/memories'),
  ]);
  const pageLink = (n: number) => `/admin/assistant?${new URLSearchParams({ tab: 'conversations', page: String(n), ...(search ? { q: search } : {}) })}`;

  return (
    <>
      <section className={card}>
        <h2 className="text-base font-semibold">Your conversations</h2>
        <p className="mt-1 text-sm text-ink-muted">Only you can see these. Other staff cannot, whatever their role.</p>
        <form className="mt-3 flex gap-2" action="/admin/assistant">
          <input type="hidden" name="tab" value="conversations" />
          <input name="q" defaultValue={search} placeholder="Search what was said" aria-label="Search conversations" className="w-full max-w-sm rounded-lg border border-line px-3 py-2 text-sm focus:border-ink focus:outline-none" />
          <button type="submit" className="rounded-lg border border-line px-3 py-2 text-sm font-medium hover:border-ink">Search</button>
        </form>
        <Failed result={list} />
        {list.ok ? (
          <>
            {list.data.items.length === 0 ? <p className="mt-4 text-sm text-ink-muted">{search ? 'Nothing matches that.' : 'Nothing yet.'}</p> : null}
            <ul className="mt-3 flex flex-col divide-y divide-line">
              {list.data.items.map((c) => (
                <li key={c.id}>
                  <Link href={`/admin/assistant/conversations/${c.id}`} className="block py-3 text-sm hover:bg-canvas">
                    <span className="font-medium">{c.title}</span>
                    <span className="block text-ink-muted">
                      {[c.kind === 'NEARBY' ? 'Nearby conversation' : null, formatRelative(c.lastMessageAt), `${c.messageCount} messages`, c.deviceName].filter(Boolean).join(' · ')}
                    </span>
                    {c.summary ? <span className="block text-ink-muted">{c.summary}</span> : null}
                  </Link>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex gap-4 text-sm">
              {page > 1 ? <Link className="underline" href={pageLink(page - 1)}>Newer</Link> : null}
              {page * PAGE_SIZE < list.data.total ? <Link className="underline" href={pageLink(page + 1)}>Older</Link> : null}
            </div>
          </>
        ) : null}
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">What it remembers about you</h2>
        <Failed result={memories} />
        {memories.ok && memories.data.length === 0 ? <p className="mt-2 text-sm text-ink-muted">Nothing yet. Tell it something worth remembering.</p> : null}
        {memories.ok ? (
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {memories.data.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">{m.content}</span>
                <ConfirmButton label="Forget" question="Forget this?" action={deleteMemory.bind(null, m.id)} />
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </>
  );
}

type Usage = {
  days: number; turns: number; failures: number;
  byModel: Array<{ kind: 'LLM' | 'TTS' | 'STT'; model: string; requests: number; inputTokens: number; cachedTokens: number; outputTokens: number; characters: number; audioSeconds: number }>;
  byDay: Array<{ day: string; requests: number }>;
};
const KIND = { LLM: 'Thinking', TTS: 'Speaking', STT: 'Listening' };
const n = (value: number) => value.toLocaleString('en-IN');

async function UsageTab({ days }: { days: number }) {
  const usage = await apiAuthed<Usage>('admin', `/admin/assistant/usage?days=${days}`);
  if (!usage.ok) return <Failed result={usage} />;
  const { data } = usage;
  return (
    <section className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold">Last {data.days} days</h2>
        <p className="flex gap-4 text-sm">
          {[7, 30].map((d) => <Link key={d} href={`/admin/assistant?tab=usage&days=${d}`} className={d === data.days ? 'font-medium' : 'text-ink-muted underline'}>{d} days</Link>)}
        </p>
      </div>
      <p className="mt-2 text-sm">
        {n(data.turns)} messages from everyone who uses it{data.failures > 0 ? `, ${n(data.failures)} failed requests` : ''}.
        <span className="block text-ink-muted">Counted as the providers report it. For what it cost, check each provider’s own billing page.</span>
      </p>
      {data.byModel.length > 0 ? (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-ink-muted"><tr>{['For', 'Model', 'Requests', 'Amount'].map((h) => <th key={h} className="py-2 pr-6 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {data.byModel.map((m) => (
                <tr key={m.kind + m.model} className="border-t border-line align-top">
                  <td className="py-2 pr-6">{KIND[m.kind]}</td>
                  <td className="py-2 pr-6 font-mono text-xs leading-5">{m.model}</td>
                  <td className="py-2 pr-6 tabular-nums">{n(m.requests)}</td>
                  <td className="py-2 tabular-nums">
                    {m.kind === 'LLM' ? `${n(m.inputTokens)} tokens in, ${n(m.cachedTokens)} from cache, ${n(m.outputTokens)} out`
                      : m.kind === 'TTS' ? `${n(m.characters)} characters` : `${n(Math.round(m.audioSeconds / 60))} minutes of audio`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {data.byDay.length > 0 ? (
        <>
          <h3 className="mt-6 text-sm font-medium">Requests by day</h3>
          <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-3">
            {data.byDay.map((d) => (
              <li key={d.day} className="flex justify-between gap-4 sm:pr-8">
                <span className="text-ink-muted">{new Date(`${d.day}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
                <span className="tabular-nums">{n(d.requests)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
