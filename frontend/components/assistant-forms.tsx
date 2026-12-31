'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import {
  createPairingCode, loadVoices, removeKey, saveKey, savePersona, saveSettings, testAssistant,
} from '@/app/(admin)/admin/assistant/actions';
import type {
  ActionResult, AssistantCredential, AssistantSettings, Capability, CredentialKind, Persona, Voice,
} from '@/lib/assistant-types';

const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm focus:border-ink focus:outline-none';
const label = 'block text-sm font-medium';
const hint = 'mt-1 text-xs text-ink-muted';
const primary = 'rounded-lg bg-ink px-3 py-2 text-sm font-medium text-white disabled:opacity-50';
const secondary = 'rounded-lg border border-line px-3 py-2 text-sm font-medium hover:border-ink disabled:opacity-50';
const card = 'rounded-xl border border-line bg-white p-5';

function Problem({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-state-danger/30 bg-state-danger/5 p-3 text-sm text-state-danger">
      {message}
    </p>
  );
}

/** Runs one action at a time and remembers how it went. */
function useAction() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const run = (work: () => Promise<ActionResult>, after?: () => void) => {
    setError(null);
    setSaved(false);
    start(async () => {
      const result = await work();
      if (result.ok) {
        setSaved(true);
        after?.();
      } else setError(result.message);
    });
  };
  return { pending, error, saved, run };
}

function SaveRow({ pending, saved, error }: { pending: boolean; saved: boolean; error: string | null }) {
  return (
    <>
      <Problem message={error} />
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={primary}>{pending ? 'Saving…' : 'Save'}</button>
        <span role="status" className="text-sm text-state-success">{saved && !pending ? 'Saved. Connected devices are updated.' : ''}</span>
      </div>
    </>
  );
}

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const numberOrNull = (data: FormData, name: string) => (text(data, name) === '' ? null : Number(text(data, name)));

// ── On/off and test ──

export function StatusControls({ enabled, ready }: { enabled: boolean; ready: boolean }) {
  const toggle = useAction();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<Awaited<ReturnType<typeof testAssistant>> | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={toggle.pending} onClick={() => toggle.run(() => saveSettings({ enabled: !enabled }))}>
          {enabled ? 'Switch off' : 'Switch on'}
        </button>
        <button
          type="button" className={secondary} disabled={pending || !ready || !enabled}
          onClick={() => { setResult(null); start(async () => setResult(await testAssistant())); }}
        >
          {pending ? 'Asking…' : 'Say hello'}
        </button>
      </div>
      <Problem message={toggle.error ?? (result && !result.ok ? result.message : null)} />
      {result?.ok ? (
        <p className="rounded-lg border border-state-success/30 bg-state-success/5 p-3 text-sm">
          “{result.data.reply}” <span className="text-ink-muted">· {result.data.model}</span>
        </p>
      ) : null}
    </div>
  );
}

// ── Model ──

const MODELS: Record<string, string[]> = {
  ANTHROPIC: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'],
  OPENAI_COMPATIBLE: [],
};

export function ModelForm({ settings }: { settings: AssistantSettings }) {
  const { run, ...state } = useAction();
  const [provider, setProvider] = useState(settings.llmProvider);
  return (
    <form
      className={`${card} flex flex-col gap-4`}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        run(() => saveSettings({
          llmProvider: provider,
          model: text(data, 'model'),
          effort: text(data, 'effort') || null,
          maxOutputTokens: Number(text(data, 'maxOutputTokens')),
          historyMessages: Number(text(data, 'historyMessages')),
          dailyTurnLimit: numberOrNull(data, 'dailyTurnLimit'),
        }));
      }}
    >
      <h2 className="text-base font-semibold">AI model</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="llmProvider">Provider</label>
          <select id="llmProvider" className={field} value={provider} onChange={(e) => setProvider(e.target.value as typeof provider)}>
            <option value="ANTHROPIC">Anthropic (Claude)</option>
            <option value="OPENAI_COMPATIBLE">Other, OpenAI-compatible</option>
          </select>
          <p className={hint}>Uses the matching key below.</p>
        </div>
        <div>
          <label className={label} htmlFor="model">Model</label>
          <input id="model" name="model" required maxLength={120} list="models" defaultValue={settings.model} className={`${field} font-mono`} />
          <datalist id="models">{(MODELS[provider] ?? []).map((m) => <option key={m} value={m} />)}</datalist>
          <p className={hint}>The provider’s exact model name. Smaller models answer sooner and cost less.</p>
        </div>
        <div>
          <label className={label} htmlFor="effort">Thinking effort</label>
          <select id="effort" name="effort" defaultValue={settings.effort ?? ''} className={field} disabled={provider !== 'ANTHROPIC'}>
            <option value="low">Low: quickest replies</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="xhigh">Extra high</option>
            <option value="max">Maximum: slowest</option>
            <option value="">Leave to the model</option>
          </select>
          <p className={hint}>Higher means a longer pause before it speaks.</p>
        </div>
        <div>
          <label className={label} htmlFor="dailyTurnLimit">Daily limit per person</label>
          <input id="dailyTurnLimit" name="dailyTurnLimit" type="number" min={1} max={100000} defaultValue={settings.dailyTurnLimit ?? ''} className={field} />
          <p className={hint}>Messages in any 24 hours. Leave empty for no limit.</p>
        </div>
        <div>
          <label className={label} htmlFor="historyMessages">Messages it looks back over</label>
          <input id="historyMessages" name="historyMessages" type="number" required min={2} max={200} defaultValue={settings.historyMessages} className={field} />
          <p className={hint}>Within a conversation. It can still search older ones.</p>
        </div>
        <div>
          <label className={label} htmlFor="maxOutputTokens">Longest reply, in tokens</label>
          <input id="maxOutputTokens" name="maxOutputTokens" type="number" required min={1024} max={64000} defaultValue={settings.maxOutputTokens} className={field} />
          <p className={hint}>Includes thinking, so keep it well above what it says.</p>
        </div>
      </div>
      <SaveRow {...state} />
    </form>
  );
}

// ── Keys ──

const KEYS: Array<{ kind: CredentialKind; name: string; use: string }> = [
  { kind: 'ANTHROPIC', name: 'Anthropic', use: 'The assistant’s thinking, when the provider is Anthropic.' },
  { kind: 'OPENAI_COMPATIBLE', name: 'OpenAI-compatible', use: 'The assistant’s thinking, when the provider is another service.' },
  { kind: 'ELEVENLABS', name: 'ElevenLabs', use: 'Natural voices, live transcription and telling speakers apart. Optional: without it, devices use their own.' },
];

export function KeysPanel({ credentials }: { credentials: AssistantCredential[] }) {
  return (
    <section className={card}>
      <h2 className="text-base font-semibold">API keys</h2>
      <p className="mt-1 text-sm text-ink-muted">Encrypted before they are stored. Devices never receive them, and nothing here can show one again.</p>
      <ul className="mt-4 flex flex-col divide-y divide-line">
        {KEYS.map((k) => <KeyRow key={k.kind} {...k} current={credentials.find((c) => c.kind === k.kind)} />)}
      </ul>
    </section>
  );
}

function KeyRow({ kind, name, use, current }: (typeof KEYS)[number] & { current?: AssistantCredential }) {
  const [open, setOpen] = useState(false);
  const { run, pending, error } = useAction();
  const form = useRef<HTMLFormElement>(null);
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{name}</p>
          <p className="text-sm text-ink-muted">{use}</p>
          <p className="mt-1 text-sm">
            {current ? (
              <>Key ending <span className="font-mono">{current.lastFour ?? '????'}</span>{current.baseUrl ? <span className="break-all text-ink-muted"> · {current.baseUrl}</span> : null}</>
            ) : <span className="text-ink-muted">Not added</span>}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={secondary} onClick={() => setOpen(!open)}>{current ? 'Replace' : 'Add key'}</button>
          {current ? <ConfirmButton label="Remove" question={`Remove the ${name} key?`} action={() => removeKey(kind)} /> : null}
        </div>
      </div>
      {open ? (
        <form
          ref={form} className="flex flex-col gap-3 rounded-lg border border-line bg-canvas p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const token = String(data.get('token') ?? '');
            const baseUrl = text(data, 'baseUrl') || undefined;
            // Cleared whatever happens: a key left in a field survives in the page.
            form.current?.reset();
            run(() => saveKey({ kind, token, baseUrl }), () => setOpen(false));
          }}
        >
          {kind === 'OPENAI_COMPATIBLE' ? (
            <div>
              <label className={label} htmlFor="baseUrl">Service address</label>
              <input id="baseUrl" name="baseUrl" type="url" required defaultValue={current?.baseUrl ?? ''} placeholder="https://api.openai.com/v1" className={`${field} font-mono`} />
            </div>
          ) : null}
          <div>
            <label className={label} htmlFor={`token-${kind}`}>Key</label>
            <input id={`token-${kind}`} name="token" type="password" required minLength={8} maxLength={4096} autoComplete="off" spellCheck={false} className={`${field} font-mono`} />
          </div>
          <Problem message={error} />
          <div className="flex gap-2">
            <button type="submit" disabled={pending} className={primary}>{pending ? 'Saving…' : 'Save key'}</button>
            <button type="button" className={secondary} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      ) : null}
    </li>
  );
}

/** Asks in place. A browser dialog would block the page behind it. */
export function ConfirmButton({ label: name, question, action, then }: { label: string; question: string; action: () => Promise<ActionResult>; then?: string }) {
  const [asking, setAsking] = useState(false);
  const { run, pending, error } = useAction();
  const router = useRouter();
  if (!asking) return <button type="button" className={secondary} onClick={() => setAsking(true)}>{name}</button>;
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      {question}
      <button
        type="button" disabled={pending} className="rounded-lg bg-state-danger px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        onClick={() => run(action, () => { setAsking(false); if (then) router.push(then); })}
      >
        {pending ? 'Working…' : name}
      </button>
      <button type="button" className={secondary} onClick={() => setAsking(false)}>Cancel</button>
      <Problem message={error} />
    </span>
  );
}

// ── Voice ──

export function VoiceForm({ settings, hasVoiceKey }: { settings: AssistantSettings; hasVoiceKey: boolean }) {
  const { run, ...state } = useAction();
  return (
    <form
      className={`${card} flex flex-col gap-4`}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        run(() => saveSettings({
          assistantName: text(data, 'assistantName'),
          nameAliases: text(data, 'nameAliases').split(',').map((s) => s.trim()).filter(Boolean),
          language: text(data, 'language') || null,
          sttEngine: text(data, 'sttEngine'),
          ttsEngine: text(data, 'ttsEngine'),
          sttModel: text(data, 'sttModel'),
          ttsModel: text(data, 'ttsModel'),
          nearbyEnabled: data.get('nearbyEnabled') === 'on',
        }));
      }}
    >
      <h2 className="text-base font-semibold">Listening and speaking</h2>
      {hasVoiceKey ? null : (
        <p className="rounded-lg border border-state-info/30 bg-state-info/5 p-3 text-sm text-ink-muted">
          Cloud options take effect once an ElevenLabs key is added. Until then devices use their own voice and recognizer.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="assistantName">Name</label>
          <input id="assistantName" name="assistantName" required minLength={2} maxLength={40} defaultValue={settings.assistantName} className={field} />
          <p className={hint}>What it calls itself, and what it answers to in a nearby conversation.</p>
        </div>
        <div>
          <label className={label} htmlFor="nameAliases">Other spellings of the name</label>
          <input id="nameAliases" name="nameAliases" defaultValue={settings.nameAliases.join(', ')} className={field} />
          <p className={hint}>As a transcript might write it. Separate with commas.</p>
        </div>
        <div>
          <label className={label} htmlFor="sttEngine">Listening</label>
          <select id="sttEngine" name="sttEngine" defaultValue={settings.sttEngine} className={field}>
            <option value="DEVICE">On the device</option>
            <option value="CLOUD">ElevenLabs: better at accents, tells speakers apart</option>
          </select>
        </div>
        <div>
          <label className={label} htmlFor="ttsEngine">Speaking</label>
          <select id="ttsEngine" name="ttsEngine" defaultValue={settings.ttsEngine} className={field}>
            <option value="DEVICE">The device’s own voice</option>
            <option value="CLOUD">ElevenLabs: natural voices</option>
          </select>
          <p className={hint}>Each personality also needs a voice chosen below.</p>
        </div>
        <div>
          <label className={label} htmlFor="sttModel">Listening model</label>
          <input id="sttModel" name="sttModel" required defaultValue={settings.sttModel} className={`${field} font-mono`} />
        </div>
        <div>
          <label className={label} htmlFor="ttsModel">Speaking model</label>
          <input id="ttsModel" name="ttsModel" required defaultValue={settings.ttsModel} className={`${field} font-mono`} />
        </div>
        <div>
          <label className={label} htmlFor="language">Language</label>
          <input id="language" name="language" defaultValue={settings.language ?? ''} placeholder="en-IN" className={field} />
          <p className={hint}>For example en-IN or hi-IN. Leave empty to detect it, which suits mixed Hindi and English.</p>
        </div>
        <label className="flex items-start gap-2 self-center text-sm">
          <input type="checkbox" name="nearbyEnabled" defaultChecked={settings.nearbyEnabled} className="mt-0.5" />
          <span>Allow nearby conversations<span className="block text-xs text-ink-muted">Each one still has to be started by hand, with everyone’s agreement.</span></span>
        </label>
      </div>
      <SaveRow {...state} />
    </form>
  );
}

// ── Personalities ──

const NEW_PERSONA: Omit<Persona, 'id'> = {
  name: '', description: '', prompt: '', voiceGender: 'NEUTRAL', voiceId: null, stability: 0.5, style: 0, speed: 1, pitch: 1, isActive: true,
};

export function PersonaForm({ persona, canPickVoice }: { persona: Persona | null; canPickVoice: boolean }) {
  const [open, setOpen] = useState(false);
  const { run, ...state } = useAction();
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [loading, start] = useTransition();
  const p = persona ?? NEW_PERSONA;
  const [voiceId, setVoiceId] = useState(p.voiceId ?? '');
  const key = persona?.id ?? 'new';
  const preview = voices?.find((v) => v.id === voiceId)?.previewUrl;

  if (!open) return <button type="button" className={secondary} onClick={() => setOpen(true)}>{persona ? 'Edit' : 'Add a personality'}</button>;

  const slider = (name: 'stability' | 'style' | 'speed' | 'pitch', title: string, min: number, max: number, note: string) => (
    <div>
      <label className={label} htmlFor={`${name}-${key}`}>{title}</label>
      <input id={`${name}-${key}`} name={name} type="range" min={min} max={max} step={0.05} defaultValue={p[name]} className="w-full" />
      <p className={hint}>{note}</p>
    </div>
  );

  return (
    <form
      className="flex w-full flex-col gap-4 rounded-lg border border-line bg-canvas p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        run(() => savePersona(persona?.id ?? null, {
          name: text(data, 'name'), description: text(data, 'description'), prompt: text(data, 'prompt'),
          voiceGender: text(data, 'voiceGender'), voiceId: voiceId || null,
          stability: Number(data.get('stability')), style: Number(data.get('style')),
          speed: Number(data.get('speed')), pitch: Number(data.get('pitch')),
          isActive: data.get('isActive') === 'on',
        }), () => setOpen(false));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor={`name-${key}`}>Name</label>
          <input id={`name-${key}`} name="name" required minLength={2} maxLength={40} defaultValue={p.name} className={field} />
        </div>
        <div>
          <label className={label} htmlFor={`description-${key}`}>Short description</label>
          <input id={`description-${key}`} name="description" maxLength={200} defaultValue={p.description} className={field} />
        </div>
      </div>
      <div>
        <label className={label} htmlFor={`prompt-${key}`}>How it behaves</label>
        <textarea id={`prompt-${key}`} name="prompt" required minLength={10} maxLength={4000} rows={5} defaultValue={p.prompt} className={field} />
        <p className={hint}>Written to the assistant: “You are…”.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor={`gender-${key}`}>Voice type</label>
          <select id={`gender-${key}`} name="voiceGender" defaultValue={p.voiceGender} className={field}>
            <option value="FEMALE">Female</option><option value="MALE">Male</option><option value="NEUTRAL">No preference</option>
          </select>
          <p className={hint}>Used to pick a device voice.</p>
        </div>
        <div>
          <label className={label} htmlFor={`voice-${key}`}>ElevenLabs voice</label>
          {voices ? (
            <select id={`voice-${key}`} value={voiceId} onChange={(e) => setVoiceId(e.target.value)} className={field}>
              <option value="">None: use the device voice</option>
              {voiceId && !voices.some((v) => v.id === voiceId) ? <option value={voiceId}>Current voice ({voiceId})</option> : null}
              {voices.map((v) => <option key={v.id} value={v.id}>{v.name}{v.description ? ` · ${v.description.slice(0, 60)}` : ''}</option>)}
            </select>
          ) : (
            <button
              type="button" id={`voice-${key}`} className={secondary} disabled={!canPickVoice || loading}
              onClick={() => start(async () => {
                const result = await loadVoices();
                if (result.ok) setVoices(result.data);
                else setVoiceError(result.message);
              })}
            >
              {loading ? 'Loading…' : voiceId ? 'Change voice' : 'Choose a voice'}
            </button>
          )}
          {canPickVoice ? null : <p className={hint}>Add an ElevenLabs key first.</p>}
          {preview ? <audio controls src={preview} className="mt-2 h-9 w-full" /> : null}
          <Problem message={voiceError} />
        </div>
        {slider('speed', 'Speed', 0.5, 2, 'ElevenLabs voices use 0.7 to 1.2.')}
        {slider('pitch', 'Pitch', 0.5, 2, 'Device voice only.')}
        {slider('stability', 'Steadiness', 0, 1, 'Lower is more expressive. ElevenLabs only.')}
        {slider('style', 'Expressiveness', 0, 1, 'Higher exaggerates the voice’s style. ElevenLabs only.')}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isActive" defaultChecked={p.isActive} /> Offer it on devices
      </label>
      <SaveRow {...state} />
      <button type="button" className="self-start text-sm text-ink-muted underline" onClick={() => setOpen(false)}>Close</button>
    </form>
  );
}

export function DefaultPersonaButton({ id }: { id: string }) {
  const { run, pending, error } = useAction();
  return (
    <>
      <button type="button" className={secondary} disabled={pending} onClick={() => run(() => saveSettings({ defaultPersonaId: id }))}>Make default</button>
      <Problem message={error} />
    </>
  );
}

export function InstructionsForm({ value }: { value: string }) {
  const { run, ...state } = useAction();
  return (
    <form className={`${card} flex flex-col gap-4`} onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); run(() => saveSettings({ systemPrompt: text(data, 'systemPrompt') })); }}>
      <div>
        <label className="text-base font-semibold" htmlFor="systemPrompt">Your instructions</label>
        <p className={hint}>Added for every personality. For example: “Call me boss. Prefer Hindi songs. Keep mornings short.”</p>
        <textarea id="systemPrompt" name="systemPrompt" rows={5} maxLength={8000} defaultValue={value} className={`${field} mt-2`} />
      </div>
      <SaveRow {...state} />
    </form>
  );
}

// ── Abilities ──

export function CapabilitiesPanel({ capabilities }: { capabilities: Capability[] }) {
  const groups = [...new Set(capabilities.map((c) => c.group))];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {groups.map((group) => (
        <section key={group} className={card}>
          <h2 className="text-base font-semibold">{group}</h2>
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {capabilities.filter((c) => c.group === group).map((c) => <CapabilityRow key={c.key} capability={c} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

function CapabilityRow({ capability: c }: { capability: Capability }) {
  const { run, pending, error } = useAction();
  const change = (next: { enabled?: boolean; confirm?: boolean }) => run(() => saveSettings({ capabilities: [{ key: c.key, ...next }] }));
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-4">
        <label className="flex items-start gap-2 text-sm font-medium">
          <input type="checkbox" className="mt-0.5" checked={c.enabled} disabled={pending} onChange={(e) => change({ enabled: e.target.checked })} />
          <span>{c.label}{c.needs ? <span className="block text-xs font-normal text-ink-muted">Needs {c.needs}</span> : null}</span>
        </label>
        {c.confirmPolicy === 'always' ? (
          <span className="shrink-0 text-xs text-ink-muted">Always asks first</span>
        ) : (
          <label className="flex shrink-0 items-center gap-1.5 text-xs text-ink-muted">
            <input type="checkbox" checked={c.confirm} disabled={pending || !c.enabled} onChange={(e) => change({ confirm: e.target.checked })} /> Ask first
          </label>
        )}
      </div>
      <Problem message={error} />
    </li>
  );
}

// ── Pairing ──

export function PairDevice() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<Awaited<ReturnType<typeof createPairingCode>> | null>(null);
  const [origin, setOrigin] = useState('');
  const code = result?.ok ? result.data : null;

  useEffect(() => {
    setOrigin(window.location.origin);
    if (!code) return;
    // The device appears here on its own once it has paired.
    const timer = setInterval(() => router.refresh(), 4000);
    const stop = setTimeout(() => setResult(null), new Date(code.expiresAt).getTime() - Date.now());
    return () => { clearInterval(timer); clearTimeout(stop); };
  }, [code, router]);

  return (
    <section className={card}>
      <h2 className="text-base font-semibold">Pair a device</h2>
      {code ? (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-sm">In the app, enter this address and code within 10 minutes.</p>
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-2 text-sm">
            <dt className="text-ink-muted">Address</dt><dd className="break-all font-mono">{origin}</dd>
            <dt className="text-ink-muted">Code</dt><dd className="font-mono text-3xl font-semibold tracking-widest">{code.code}</dd>
          </dl>
          {origin.startsWith('https://') ? (
            <a className={`${secondary} self-start`} href={`vasu://pair?server=${encodeURIComponent(origin)}&code=${encodeURIComponent(code.code)}`}>
              I’m on that device: open the app
            </a>
          ) : (
            <p className="text-sm text-state-warning">The app only connects over https. Open the panel at its https address and pair from there.</p>
          )}
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <p className="max-w-prose text-sm text-ink-muted">The device gets a key of its own that opens the assistant and nothing else in this panel. You can remove it at any time.</p>
          <button type="button" className={`${primary} self-start`} disabled={pending} onClick={() => start(async () => setResult(await createPairingCode()))}>
            {pending ? 'Creating…' : 'Create a pairing code'}
          </button>
          <Problem message={result && !result.ok ? result.message : null} />
        </div>
      )}
    </section>
  );
}
