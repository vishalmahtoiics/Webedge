import { CANNOT, browserTask, opened, waiting, type BrowserTask } from './browser-tools';
import { BrowserListener, StreamListener, type Listener } from './listener';
import { Speaker } from './speaker';
import type { ActionNote, Device, DeviceConfig, Incoming, SavedMessage } from './types';
import { isBargeIn, isEcho, isStop, spokenAnswer } from './words';

export type ChatMessage = {
  key: string;
  /** Null until the server has saved it. */
  id: string | null;
  role: 'USER' | 'ASSISTANT';
  text: string;
  actions: ActionNote[];
  links: BrowserTask[];
};

export type Connection = 'connecting' | 'online' | 'offline' | 'elsewhere' | 'signedOut';

export type State = {
  connection: Connection;
  config: DeviceConfig;
  devices: Device[];
  conversationId: string | null;
  messages: ChatMessage[];
  voice: 'off' | 'starting' | 'on';
  thinking: boolean;
  speaking: boolean;
  /** Words as they are being heard. */
  hearing: string;
  confirm: { callId: string; summary: string } | null;
  notice: string | null;
  /** Counts up when the list of conversations may have changed. */
  historyVersion: number;
};

type Turn = { id: string; speak: boolean };
export type Api = {
  isSignedOut(): Promise<boolean>;
  readConversation(id: string): Promise<{ ok: true; messages: SavedMessage[] } | { ok: false; message: string }>;
};

const LIVE_PATH = '/api/v1/assistant/live';
/** How long after falling silent the recognizer may still report the echo. */
const ECHO_MS = 1500;
/** Microphone audio waiting to be sent past this is dropped, not queued. */
const MAX_BUFFERED = 256 * 1024;

/** One browser's side of the conversation: the connection, the voice, the chat. */
export class VasuSession {
  private state: State;
  private readonly listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private listener: Listener | null = null;
  private streaming = false;
  private streamStartedAt = 0;
  /** The reply being generated. */
  private turn: Turn | null = null;
  /** The reply that can still be interrupted: it may play on after it is done. */
  private lastTurn: Turn | null = null;
  private quietAt = -Infinity;
  private interruptedAt = -Infinity;
  private readonly speaker: Speaker;

  constructor(config: DeviceConfig, private readonly api: Api) {
    this.state = {
      connection: 'connecting', config, devices: [], conversationId: null, messages: [], voice: 'off',
      thinking: false, speaking: false, hearing: '', confirm: null, notice: null, historyVersion: 0,
    };
    this.speaker = new Speaker(
      () => this.state.config.persona,
      () => {
        if (!this.speaker.speaking) this.quietAt = performance.now();
        this.set({ speaking: this.speaker.speaking });
      },
    );
  }

  // ── For React ──

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly snapshot = () => this.state;
  readonly level = () => (this.state.speaking ? this.speaker.level() : (this.listener?.level() ?? 0));

  private set(change: Partial<State>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  // ── Connection ──

  open(): void {
    window.addEventListener('online', this.reconnectNow);
    this.connect();
  }

  close(): void {
    window.removeEventListener('online', this.reconnectNow);
    if (this.retry) clearTimeout(this.retry);
    this.stopVoice();
    this.speaker.close();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  readonly reconnectNow = () => {
    if (this.state.connection === 'online' || this.state.connection === 'signedOut') return;
    this.attempts = 0;
    this.connect();
  };

  private connect(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const previous = this.socket;
    this.socket = null;
    previous?.close();

    this.set({ connection: 'connecting' });
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${LIVE_PATH}`);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    let opened = false;
    socket.onopen = () => (opened = true);
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (this.socket !== socket) return;
      if (typeof data === 'string') this.receive(JSON.parse(data) as Incoming);
      else this.speaker.audio(data);
    };
    socket.onclose = ({ code, reason }) => {
      if (this.socket !== socket) return;
      this.socket = null;
      void this.lost(code, reason, opened);
    };
  }

  private async lost(code: number, reason: string, opened: boolean): Promise<void> {
    const unanswered = this.turn !== null;
    this.turn = null;
    this.streaming = false;
    this.set({
      thinking: false, confirm: null, hearing: '', messages: this.state.messages.filter((m) => m.id || m.text || m.role === 'USER'),
      ...(unanswered ? { notice: 'The connection dropped before the reply was finished.' } : {}),
    });
    // The server keeps one connection per device: the newest tab has it now.
    // Taking it back unasked would have two tabs fighting over it for ever.
    if (reason === 'replaced') {
      this.stopVoice();
      return this.set({ connection: 'elsewhere' });
    }
    // A refused connection looks the same to a page as a failed one.
    if (code === 4401 || (!opened && (await this.api.isSignedOut().catch(() => false)))) {
      this.stopVoice();
      return this.set({ connection: 'signedOut' });
    }
    if (this.socket) return; // reconnected while asking
    this.set({ connection: 'offline' });
    const delay = Math.min(15_000, 1000 * 2 ** this.attempts++) * (0.8 + Math.random() * 0.4);
    this.retry = setTimeout(() => this.connect(), delay);
  }

  private send(message: Record<string, unknown>): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  private receive(message: Incoming): void {
    switch (message.type) {
      case 'ready':
        this.attempts = 0;
        this.set({ connection: 'online', config: message.config });
        this.send({ type: 'hello', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        if (this.state.conversationId) void this.openConversation(this.state.conversationId);
        if (this.listener instanceof StreamListener) this.startStream();
        return;
      case 'config':
        return this.set({ config: message.config });
      case 'devices':
        return this.set({ devices: message.devices });

      case 'turn.started':
        if (message.turnId !== this.turn?.id) return;
        this.identify(`${message.turnId}:USER`, message.userMessageId ?? null);
        return this.set({ conversationId: message.conversationId });
      case 'turn.delta':
        return this.edit(`${message.turnId}:ASSISTANT`, (m) => ({ ...m, text: m.text + message.text }));
      case 'turn.done':
        return this.finished(message);
      case 'speak':
        return this.speaker.say(message.turnId, message.index, message.text);
      case 'audio.begin':
        return this.speaker.audioBegin(message.turnId, message.index, message.text);
      case 'audio.end':
        return;

      case 'confirm.request':
        return this.set({ confirm: { callId: message.callId, summary: message.summary } });
      case 'confirm.withdrawn':
        if (this.state.confirm?.callId === message.callId) this.set({ confirm: null });
        return;
      case 'tool.call':
        return this.runTool(message);

      case 'heard.partial':
        return this.heardPartial(message.text);
      case 'heard.final':
        return this.heardFinal(message.text);
      case 'listen.started':
        this.streaming = this.listener instanceof StreamListener;
        if (this.streaming) this.set({ voice: 'on' });
        return;
      case 'listen.stopped':
        this.streaming = false;
        if (!(this.listener instanceof StreamListener)) return;
        // Closed without a fault, such as after a long silence: carry on, but
        // not in a loop with a service that keeps hanging up.
        if (message.problem === null && performance.now() - this.streamStartedAt > 5000) return this.startStream();
        this.stopVoice();
        return this.set({ notice: message.problem ?? 'The voice service stopped listening.' });

      case 'message.saved':
        return this.saved(message.message);
      case 'conversation.deleted':
        if (message.id === null || message.id === this.state.conversationId) this.newConversation();
        return this.historyChanged();
      case 'conversation.changed':
        return this.historyChanged();

      case 'notice':
        return this.set({ notice: message.message });
      case 'error':
        this.set({ notice: message.message });
        if (message.turnId && message.turnId === this.turn?.id) {
          this.turn = null;
          this.set({ thinking: false, messages: this.state.messages.filter((m) => m.key !== `${message.turnId}:ASSISTANT` || m.text) });
        } else if (!message.turnId && this.state.voice === 'starting') {
          this.stopVoice();
        }
        return;
      case 'closing':
        return;
    }
  }

  // ── Chat ──

  say(text: string, mode: 'voice' | 'text'): boolean {
    const words = text.trim();
    if (!words || this.state.connection !== 'online') return false;
    if (this.turn || this.speaker.speaking) this.interrupt();

    // Typing in the middle of a spoken conversation does not end it.
    const turn: Turn = { id: uuid(), speak: this.listener !== null };
    const sent = this.send({
      type: 'user.message', turnId: turn.id, conversationId: this.state.conversationId, text: words, mode, speak: turn.speak,
    });
    if (!sent) return false;
    this.turn = turn;
    this.lastTurn = turn;
    this.speaker.begin(turn.id);
    this.set({
      thinking: true, hearing: '', notice: null,
      messages: [...this.state.messages, blank(`${turn.id}:USER`, 'USER', words), blank(`${turn.id}:ASSISTANT`, 'ASSISTANT', '')],
    });
    return true;
  }

  /** Stops the reply, and tells the server how much of it was heard. */
  interrupt(): void {
    const turn = this.turn ?? this.lastTurn;
    const heard = this.speaker.stop();
    this.interruptedAt = performance.now();
    if (turn) this.send({ type: 'turn.cancel', turnId: turn.id, ...(turn.speak ? { heard } : {}) });
    this.turn = null;
    this.lastTurn = null;
    this.set({ thinking: false, confirm: null });
  }

  answer(approved: boolean): void {
    if (!this.state.confirm) return;
    this.send({ type: 'confirm.result', callId: this.state.confirm.callId, approved });
    this.set({ confirm: null, hearing: '' });
  }

  newConversation(): void {
    if (this.turn || this.speaker.speaking) this.interrupt();
    this.set({ conversationId: null, messages: [], notice: null });
  }

  async openConversation(id: string): Promise<void> {
    if (id !== this.state.conversationId) {
      this.newConversation();
      this.set({ conversationId: id });
    }
    const result = await this.api.readConversation(id).catch(() => ({ ok: false as const, message: "That conversation couldn't be opened." }));
    // They may have moved on, or started talking, while it loaded.
    if (this.state.conversationId !== id || this.turn) return;
    if (!result.ok) return this.set({ notice: result.message });
    this.set({ messages: result.messages.map(fromSaved) });
  }

  dismissNotice(): void {
    this.set({ notice: null });
  }

  private finished(done: Extract<Incoming, { type: 'turn.done' }>): void {
    if (this.turn?.id === done.turnId) {
      this.turn = null;
      this.set({ thinking: false });
    }
    const key = `${done.turnId}:ASSISTANT`;
    if (!done.messageId) return this.set({ messages: this.state.messages.filter((m) => m.key !== key || m.links.length > 0) });
    this.identify(key, done.messageId);
    this.edit(key, (m) => ({ ...m, text: done.text }));
  }

  /** From any of this person's devices, this one included. */
  private saved(message: SavedMessage): void {
    this.historyChanged();
    const known = this.state.messages.find((m) => m.id === message.id);
    if (known) return this.edit(known.key, (m) => ({ ...m, text: message.content, actions: message.actions ?? [] }));

    // Ours arrive here before the turn names them. Match them by order: the
    // server saves each side of a conversation in the order it was sent.
    const waiting = this.state.messages.find((m) => !m.id && m.role === message.role && (m.role === 'ASSISTANT' || m.text === message.content));
    if (this.state.conversationId === null && this.turn && waiting && message.role === 'USER') {
      this.set({ conversationId: message.conversationId });
    }
    if (this.state.conversationId !== message.conversationId) return;
    if (waiting) {
      this.identify(waiting.key, message.id);
      return this.edit(waiting.key, (m) => ({ ...m, text: message.content, actions: message.actions ?? [] }));
    }
    this.set({ messages: [...this.state.messages, fromSaved(message)] });
  }

  private identify(key: string, id: string | null): void {
    if (!id) return;
    this.set({
      messages: this.state.messages.filter((m) => m.key === key || m.id !== id).map((m) => (m.key === key ? { ...m, id } : m)),
    });
  }

  private edit(key: string, change: (message: ChatMessage) => ChatMessage): void {
    this.set({ messages: this.state.messages.map((m) => (m.key === key ? change(m) : m)) });
  }

  private historyChanged(): void {
    this.set({ historyVersion: this.state.historyVersion + 1 });
  }

  // ── Tools ──

  private runTool(call: Extract<Incoming, { type: 'tool.call' }>): void {
    const reply = (ok: boolean, result: string) => this.send({ type: 'tool.result', callId: call.callId, ok, result });
    const task = browserTask(call.name, call.args);
    if (!task) return void reply(false, CANNOT);

    // `noopener` would make this return null either way, and hide a refusal.
    const tab = window.open(task.url, '_blank');
    if (tab) tab.opener = null;
    // The button stays either way: it is also how to get back to it.
    const key = this.turn && !call.requestedBy ? `${this.turn.id}:ASSISTANT` : null;
    if (key) this.edit(key, (m) => ({ ...m, links: [...m.links, task] }));
    else {
      this.set({
        messages: [...this.state.messages, { ...blank(uuid(), 'ASSISTANT', `From ${call.requestedBy ?? 'another device'}`), links: [task] }],
      });
    }
    reply(true, tab ? opened(task.label) : waiting(task.label));
  }

  // ── Voice ──

  async startVoice(): Promise<void> {
    if (this.listener || this.state.connection !== 'online') return;
    this.speaker.unlock();
    this.set({ voice: 'starting', notice: null, hearing: '' });

    const cloud = this.state.config.speechToText === 'cloud';
    const listener: Listener = cloud
      ? new StreamListener((audio) => {
          const socket = this.socket;
          if (this.streaming && socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < MAX_BUFFERED) socket.send(audio);
        })
      : new BrowserListener(this.state.config.language, {
          partial: (text) => this.heardPartial(text),
          final: (text) => this.heardFinal(text),
          failed: (problem) => {
            this.stopVoice();
            this.set({ notice: problem });
          },
        });
    this.listener = listener;
    try {
      await listener.start();
    } catch (error) {
      if (this.listener !== listener) return;
      this.stopVoice();
      return this.set({ notice: error instanceof Error ? error.message : 'The microphone could not be opened.' });
    }
    if (this.listener !== listener) return;
    if (cloud) this.startStream();
    else this.set({ voice: 'on' });
  }

  stopVoice(): void {
    const listener = this.listener;
    this.listener = null;
    this.streaming = false;
    listener?.stop();
    if (listener instanceof StreamListener) this.send({ type: 'listen.stop' });
    if (this.speaker.speaking || (this.turn?.speak && listener)) this.interrupt();
    this.set({ voice: 'off', hearing: '' });
  }

  private startStream(): void {
    this.streamStartedAt = performance.now();
    this.send({ type: 'listen.start' });
  }

  private get mayBeEcho(): boolean {
    return this.speaker.speaking || performance.now() - this.quietAt < ECHO_MS;
  }

  private heardPartial(text: string): void {
    if (!this.listener) return;
    if (this.mayBeEcho && isEcho(text, this.speaker.spoken)) return;
    this.set({ hearing: text });
    // While it waits for a yes or no, the words may be that answer.
    if (this.speaker.speaking && !this.state.confirm && isBargeIn(text, this.speaker.spoken)) this.interrupt();
  }

  private heardFinal(text: string): void {
    if (!this.listener) return;
    this.set({ hearing: '' });
    if (this.state.confirm) {
      const answer = spokenAnswer(text, this.speaker.spoken);
      if (answer !== null) return this.answer(answer);
    }
    if (this.mayBeEcho && isEcho(text, this.speaker.spoken)) return;
    if (isStop(text) && (this.turn || this.speaker.speaking || performance.now() - this.interruptedAt < 3000)) {
      if (this.turn || this.speaker.speaking) this.interrupt();
      return;
    }
    this.say(text, 'voice');
  }
}

const blank = (key: string, role: ChatMessage['role'], text: string): ChatMessage => ({ key, id: null, role, text, actions: [], links: [] });
const fromSaved = (m: SavedMessage): ChatMessage => ({ key: m.id, id: m.id, role: m.role, text: m.content, actions: m.actions ?? [], links: [] });

/** `crypto.randomUUID` is missing on a page served over plain HTTP. */
function uuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
