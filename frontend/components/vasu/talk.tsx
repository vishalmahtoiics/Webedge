'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  choosePersona, deleteConversation, isSignedOut, listConversations, readConversation, signOut,
} from '@/app/vasu/talk/actions';
import { formatRelative } from '@/lib/format';
import { VasuSession, type ChatMessage, type State } from '@/lib/vasu/session';
import type { ConversationRow, DeviceConfig } from '@/lib/vasu/types';
import { DeleteIcon, HistoryIcon, MicIcon, SendIcon, SettingsIcon, StopIcon } from './icons';
import { Orb, type OrbMood } from './orb';

type View = 'talk' | 'history' | 'settings';
const VIEWS = [
  ['talk', 'Talk', MicIcon],
  ['history', 'History', HistoryIcon],
  ['settings', 'Settings', SettingsIcon],
] as const;
const TRY = ['Hey, what are you doing?', 'Aaj dinner mein kya banau?', 'Play Arijit Singh on YouTube'];

export function Talk({ initial }: { initial: DeviceConfig }) {
  const [session] = useState(() => new VasuSession(initial, { isSignedOut, readConversation }));
  const state = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const [view, setView] = useState<View>('talk');

  useEffect(() => {
    session.open();
    return () => session.close();
  }, [session]);

  return (
    <div className="v-app" data-view={view}>
      <nav aria-label="Assistant">
        {VIEWS.map(([key, label, Icon]) => (
          <button key={key} type="button" aria-current={view === key ? 'page' : undefined} onClick={() => setView(key)}>
            <span><Icon /></span>{label}
          </button>
        ))}
      </nav>
      <Stage session={session} state={state} />
      <section className="v-panel" aria-label={VIEWS.find(([key]) => key === view)![1]}>
        {view === 'talk' ? <Chat session={session} state={state} /> : null}
        {view === 'history' ? (
          <History version={state.historyVersion} current={state.conversationId} open={(id) => { setView('talk'); void session.openConversation(id); }} />
        ) : null}
        {view === 'settings' ? <Settings state={state} /> : null}
      </section>
    </div>
  );
}

const CONNECTION: Record<State['connection'], string> = {
  connecting: 'Connecting…',
  online: 'WebEdge connected',
  offline: 'Reconnecting…',
  elsewhere: 'Open in another tab',
  signedOut: 'Signed out',
};

function Stage({ session, state }: { session: VasuSession; state: State }) {
  const { config, connection, voice } = state;
  const on = voice !== 'off';
  const mood: OrbMood = state.speaking ? 'speaking' : state.thinking ? 'thinking' : voice === 'on' ? 'listening' : 'idle';
  const online = state.devices.filter((d) => d.online).length;

  const [title, detail] =
    connection === 'signedOut' ? ['Signed out', 'This browser was removed from your devices.']
    : connection === 'elsewhere' ? ['Open in another tab', 'The conversation is in your newest tab.']
    : !config.enabled ? ['Switched off', `${config.assistantName} is switched off in the panel.`]
    : !config.ready ? ['Not ready yet', 'Add an AI key in the panel, under AI Assistant.']
    : state.hearing ? ['Listening', state.hearing]
    : state.speaking ? ['Speaking', on ? 'Talk over me to interrupt' : '']
    : state.thinking ? ['Thinking', '']
    : voice === 'starting' ? ['One moment', 'Opening the microphone']
    : on ? ['Listening', 'Go ahead, I can hear you']
    : [`Hello, ${config.preferredName ?? config.ownerName.split(' ')[0]}`, 'Tap the microphone and we’ll talk'];

  return (
    <section className="v-stage" aria-label="Voice">
      <header>
        <span className="v-dot" data-on={connection === 'online'}>{CONNECTION[connection]}</span>
        <span>{[config.persona?.name, online > 0 && `${online} ${online === 1 ? 'device' : 'devices'} online`].filter(Boolean).join(' · ')}</span>
      </header>
      <Orb mood={mood} level={session.level} className="v-orb" />
      <div className="v-status" role="status">
        <h1>{title}</h1>
        <p data-live={Boolean(state.hearing)}>{detail}</p>
      </div>

      {state.confirm ? (
        <div className="v-confirm" role="alertdialog" aria-label="Approve this?">
          <p>{state.confirm.summary}</p>
          <button type="button" className="v-button" onClick={() => session.answer(true)}>Approve</button>
          <button type="button" className="v-button v-quiet" onClick={() => session.answer(false)}>Don’t</button>
          {on ? <span>or say yes or no</span> : null}
        </div>
      ) : null}
      {state.notice ? (
        <p className="v-notice" role="alert">
          {state.notice}
          <button type="button" onClick={() => session.dismissNotice()}>Dismiss</button>
        </p>
      ) : null}

      {connection === 'signedOut' ? (
        <button type="button" className="v-button" onClick={() => location.reload()}>Sign in again</button>
      ) : connection === 'elsewhere' ? (
        <button type="button" className="v-button" onClick={session.reconnectNow}>Use it here</button>
      ) : (
        <button
          type="button" className="v-mic" data-on={on} aria-label={on ? 'Stop talking' : 'Start talking'}
          disabled={!on && (connection !== 'online' || !config.enabled || !config.ready)}
          onClick={() => (on ? session.stopVoice() : void session.startVoice())}
        >
          {on ? <StopIcon /> : <MicIcon />}
        </button>
      )}
    </section>
  );
}

function Chat({ session, state }: { session: VasuSession; state: State }) {
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const { messages, config } = state;
  const usable = state.connection === 'online' && config.enabled && config.ready;

  const last = messages[messages.length - 1];
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, last?.text, last?.links.length]);

  const send = (words: string) => {
    if (session.say(words, 'text')) setText('');
  };

  return (
    <>
      {messages.length > 0 ? (
        <div className="v-panel-head"><button type="button" className="v-link" onClick={() => session.newConversation()}>New conversation</button></div>
      ) : null}
      <div className="v-messages" role="log" aria-label="Conversation">
        {messages.length === 0 ? (
          <div className="v-try">
            <p>Try saying</p>
            {TRY.map((words) => <button key={words} type="button" className="v-link" disabled={!usable} onClick={() => send(words)}>“{words}”</button>)}
          </div>
        ) : null}
        {messages.map((m) => <Message key={m.key} message={m} />)}
        <div ref={end} />
      </div>
      <form className="v-compose" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <textarea
          aria-label={`Message ${config.assistantName}`} placeholder={`Message ${config.assistantName}`} rows={1} maxLength={16_000}
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter also accepts a word in Hindi and other input methods.
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send(text);
          }}
        />
        {state.thinking && !text.trim() ? (
          <button type="button" aria-label="Stop the reply" onClick={() => session.interrupt()}><StopIcon /></button>
        ) : (
          <button type="submit" aria-label="Send" disabled={!usable || !text.trim()}><SendIcon /></button>
        )}
      </form>
    </>
  );
}

function Message({ message: m }: { message: ChatMessage }) {
  if (m.role === 'USER') return <p className="v-mine">{m.text}</p>;
  return (
    <div className="v-theirs">
      {m.text ? <p>{m.text}</p> : m.links.length === 0 ? <p className="v-dots" aria-label="Thinking"><i /><i /><i /></p> : null}
      {m.links.map((link, i) => (
        <a key={i} className="v-button v-quiet" href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a>
      ))}
      {m.actions.map((a, i) => (
        <p key={i} className="v-action" data-outcome={a.outcome}>
          {a.summary}{a.outcome === 'done' ? '' : a.outcome === 'declined' ? ' (you said no)' : ' (didn’t work)'}
        </p>
      ))}
    </div>
  );
}

function History({ version, current, open }: { version: number; current: string | null; open: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<ConversationRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      const result = await listConversations(search.trim()).catch(() => ({ ok: false as const, message: "Your conversations couldn't be loaded." }));
      if (stale) return;
      if (result.ok) setItems(result.items);
      setProblem(result.ok ? null : result.message);
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [search, version]);

  const remove = async (id: string) => {
    const result = await deleteConversation(id);
    if (!result.ok) return setProblem(result.message);
    setAsking(null);
    setItems((rows) => rows?.filter((r) => r.id !== id) ?? null);
  };

  return (
    <div className="v-page">
      <h2>History</h2>
      <input type="search" aria-label="Search conversations" placeholder="Search conversations" value={search} onChange={(e) => setSearch(e.target.value)} />
      {problem ? <p className="v-error" role="alert">{problem}</p> : null}
      {items?.length === 0 ? <p>{search ? 'Nothing matches that.' : 'Your conversations will show up here, from every device.'}</p> : null}
      <ul>
        {items?.map((c) => (
          <li key={c.id}>
            <button type="button" className="v-row" aria-current={c.id === current ? 'true' : undefined} onClick={() => open(c.id)}>
              <strong>{c.title}</strong>
              <span>{[formatRelative(c.lastMessageAt), c.deviceName].filter(Boolean).join(' · ')}</span>
            </button>
            {asking === c.id ? (
              <>
                <button type="button" className="v-link v-danger" onClick={() => void remove(c.id)}>Delete</button>
                <button type="button" className="v-link" onClick={() => setAsking(null)}>Keep</button>
              </>
            ) : (
              <button type="button" className="v-icon" aria-label={`Delete ${c.title}`} onClick={() => setAsking(c.id)}><DeleteIcon /></button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Settings({ state }: { state: State }) {
  const { config, devices } = state;
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (action: Promise<{ ok: true } | { ok: false; message: string } | undefined>) => {
    const result = await action;
    setProblem(result && !result.ok ? result.message : null);
  };

  return (
    <div className="v-page">
      <h2>Personality</h2>
      {problem ? <p className="v-error" role="alert">{problem}</p> : null}
      <ul>
        {config.personas.map((p) => (
          <li key={p.id}>
            <button type="button" className="v-row" aria-pressed={p.id === config.persona?.id} onClick={() => void act(choosePersona(p.id))}>
              <strong>{p.name}</strong><span>{p.description}</span>
            </button>
          </li>
        ))}
      </ul>
      <h2>Your devices</h2>
      <ul>
        {devices.map((d) => (
          <li key={d.id}>
            <div className="v-row">
              <strong>{d.name}</strong>
              <span>{d.online ? 'Connected' : d.lastSeenAt ? `Last seen ${formatRelative(d.lastSeenAt)}` : 'Never connected'}</span>
            </div>
          </li>
        ))}
      </ul>
      <h2>Voice and privacy</h2>
      <p>
        {config.speechToText === 'cloud'
          ? 'While the microphone is on, your voice goes to WebEdge and its speech service to be written down. The audio is not stored; the text is, in your history.'
          : 'While the microphone is on, your browser writes down what you say. Some browsers, Chrome included, use their maker’s online service for this. The text is kept in your history.'}
      </p>
      <p><Link href="/vasu">About the assistant and the Android app</Link></p>
      <button type="button" className="v-button v-quiet" onClick={() => void act(signOut())}>Sign out of this browser</button>
    </div>
  );
}
