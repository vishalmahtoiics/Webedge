import { CANNOT, browserTask, opened, waiting, type BrowserTask } from './browser-tools';
import * as api from './api';
import { canWait, Listener, MIC_REFUSED, NO_MIC } from './listener';
import { Speaker } from './speaker';
import type { ActionNote, Device, DeviceConfig, Incoming, SavedMessage } from './types';
import { afterName, isBargeIn, isEcho, isStop, spokenAnswer } from './words';

export type ChatMessage = {
  key: string;
  /** Null until the server has saved it. */
  id: string | null;
  role: 'USER' | 'ASSISTANT';
  text: string;
  actions: ActionNote[];
  links: BrowserTask[];
};

export type Connection = 'connecting' | 'online' | 'offline' | 'signedOut';

export type State = {
  connection: Connection;
  config: DeviceConfig;
  devices: Device[];
  conversationId: string | null;
  messages: ChatMessage[];
  /** Waiting: the microphone is on, but only the assistant's name does anything. */
  voice: 'off' | 'waiting' | 'starting' | 'on';
  /** Whether it goes on listening for its name. Null when this browser can't. */
  wake: boolean | null;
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
/** Changes made on other devices are looked for this often, while the page is in view. */
const POLL_MS = 20_000;
/** How often to ask whether another device has done its part of a reply. */
const RESUME_MS = 3000;
/** A conversation this quiet is over: it goes back to waiting for its name. */
const SLEEP_MS = 30_000;
const RETRY_MS = 10_000;
const WAKE = 'vasu.wake';
/** How long after falling silent the recognizer may still report the echo. */
const ECHO_MS = 1500;
/**
 * One browser's side of the conversation: the connection, the voice, the chat.
 *
 * There is no lasting connection, because the shared hosting has none to give.
 * A message is a request whose answer streams back; what other devices did is
 * fetched every so often.
 */
export class VasuSession {
  private state: State;
  private readonly listeners = new Set<() => void>();
  private closed = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cursor: string | null = null;
  private looks = 0;
  private listener: Listener | null = null;
  /** What the current reply does next if nothing happens: ask again, or give up on an approval. */
  private later: ReturnType<typeof setTimeout> | null = null;
  /** Requests whose answer is still coming, for the reply being generated. */
  private streams = 0;
  /** The reply being generated. */
  private turn: Turn | null = null;
  /** The reply that can still be interrupted: it may play on after it is done. */
  private lastTurn: Turn | null = null;
  private quietAt = -Infinity;
  /** It was just woken by name, and the rest of that sentence is still to come. */
  private woken = false;
  private sleep: ReturnType<typeof setTimeout> | null = null;
  private interruptedAt = -Infinity;
  private readonly speaker: Speaker;

  constructor(config: DeviceConfig) {
    this.state = {
      connection: 'online', config, devices: [], conversationId: null, messages: [], voice: 'off',
      wake: canWait() ? localStorage.getItem(WAKE) !== 'off' : null,
      thinking: false, speaking: false, hearing: '', confirm: null, notice: null, historyVersion: 0,
    };
    this.speaker = new Speaker(
      () => this.state.config.persona,
      api.speech,
      () => {
        if (!this.speaker.speaking) this.quietAt = performance.now();
        this.stayAwake();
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
    document.addEventListener('visibilitychange', this.whenVisible);
    void this.send({ type: 'hello', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    void this.sync();
    void this.waitIfAllowed();
  }

  close(): void {
    this.closed = true;
    this.stopWaiting();
    window.removeEventListener('online', this.reconnectNow);
    document.removeEventListener('visibilitychange', this.whenVisible);
    if (this.timer) clearTimeout(this.timer);
    this.stopVoice();
    this.speaker.close();
  }

  readonly reconnectNow = () => {
    this.failures = 0;
    void this.sync();
  };

  private readonly whenVisible = () => {
    if (!document.hidden) this.reconnectNow();
  };

  /** Fetches what happened elsewhere, and finds out whether the panel answers. */
  private async sync(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.closed || this.state.connection === 'signedOut') return;
    const look = ++this.looks;
    const result = await api.poll(this.cursor);
    // A later look asked from the same point, so its answer has all of this one.
    if (this.closed || this.looks !== look) return;
    if (result.ok) {
      this.cursor = result.data.cursor;
      this.failures = 0;
      const back = this.state.connection === 'offline';
      this.set({ connection: 'online' });
      for (const event of result.data.events) this.receive(event);
      if (back && this.state.conversationId && !this.turn) void this.openConversation(this.state.conversationId);
    } else if (this.refused(result)) {
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const delay = this.failures === 0 ? POLL_MS : Math.min(15_000, 1000 * 2 ** this.failures) * (0.8 + Math.random() * 0.4);
    // Each request takes a process on a host that many sites share.
    if (!document.hidden) this.timer = setTimeout(() => void this.sync(), delay);
  }

  /** Notes a failed request. True when it means this browser is signed out. */
  private refused(problem: api.Failed): boolean {
    if (problem.code === 'UNAUTHENTICATED') {
      this.set({ connection: 'signedOut' });
      this.stopVoice();
      return true;
    }
    if (problem.code === 'OFFLINE' || problem.code === 'UNAVAILABLE') {
      this.failures++;
      this.set({ connection: 'offline' });
    }
    return false;
  }

  private async send(message: Record<string, unknown>): Promise<api.Result<null>> {
    const result = await api.live(message, (line) => {
      if (!this.closed) this.receive(line);
    });
    if (!result.ok && !this.closed) this.refused(result);
    return result;
  }

  /** Sends something the current reply is waiting for, and sees that reply through. */
  private async advance(message: Record<string, unknown>): Promise<void> {
    const { turn } = this;
    this.streams++;
    const result = await this.send(message);
    // Another reply has taken over, and counts its own.
    if (this.closed || this.turn !== turn) return;
    this.streams--;
    // An approval, or another device's work, leaves the reply open with nothing on its way.
    if (!turn || (result.ok && (this.streams > 0 || this.later))) return;
    this.failed(turn.id, result.ok ? 'The connection dropped before the reply was finished.' : result.message);
    if (this.state.connection === 'offline') void this.sync();
  }

  private stopWaiting(): void {
    if (this.later) clearTimeout(this.later);
    this.later = null;
  }

  private failed(turnId: string, notice: string): void {
    this.stopWaiting();
    this.turn = null;
    this.set({
      thinking: false, confirm: null, notice,
      messages: this.state.messages.filter((m) => m.key !== `${turnId}:ASSISTANT` || m.text || m.links.length > 0),
    });
  }

  private receive(message: Incoming): void {
    switch (message.type) {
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
        return this.speaker.say(message.turnId, message.index, message.text, message.cloud);
      case 'turn.waiting':
        if (message.turnId !== this.turn?.id) return;
        this.later = setTimeout(() => {
          this.later = null;
          void this.advance({ type: 'turn.resume', turnId: message.turnId });
        }, RESUME_MS);
        return;

      case 'confirm.request':
        this.set({ confirm: { callId: message.callId, summary: message.summary } });
        // A yes after this counts as a no, so it must not look like a yes.
        this.later = setTimeout(() => this.answer(false), message.expiresInMs);
        return;
      case 'confirm.withdrawn':
        if (this.state.confirm?.callId !== message.callId) return;
        this.stopWaiting();
        this.set({ confirm: null });
        return;
      case 'tool.call':
        return this.runTool(message);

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
        if (message.turnId && message.turnId === this.turn?.id) return this.failed(message.turnId, message.message);
        return this.set({ notice: message.message });
    }
  }

  // ── Chat ──

  say(text: string, mode: 'voice' | 'text'): boolean {
    const words = text.trim();
    if (!words || this.state.connection !== 'online') return false;
    if (this.turn || this.speaker.speaking) this.interrupt();

    // Typing in the middle of a spoken conversation does not end it.
    const turn: Turn = { id: crypto.randomUUID(), speak: this.state.voice === 'on' };
    this.turn = turn;
    this.lastTurn = turn;
    this.speaker.begin(turn.id);
    this.set({
      thinking: true, hearing: '', notice: null,
      messages: [...this.state.messages, blank(`${turn.id}:USER`, 'USER', words), blank(`${turn.id}:ASSISTANT`, 'ASSISTANT', '')],
    });
    this.streams = 0;
    void this.advance({
      type: 'user.message', turnId: turn.id, conversationId: this.state.conversationId, text: words, mode, speak: turn.speak,
    });
    return true;
  }

  /** Stops the reply, and tells the server how much of it was heard. */
  interrupt(): void {
    const turn = this.turn ?? this.lastTurn;
    const heard = this.speaker.stop();
    this.interruptedAt = performance.now();
    this.stopWaiting();
    if (turn) void this.send({ type: 'turn.cancel', turnId: turn.id, ...(turn.speak ? { heard } : {}) });
    this.turn = null;
    this.lastTurn = null;
    this.set({ thinking: false, confirm: null });
  }

  answer(approved: boolean): void {
    if (!this.state.confirm) return;
    const { callId } = this.state.confirm;
    this.stopWaiting();
    this.set({ confirm: null, hearing: '' });
    void this.advance({ type: 'confirm.result', callId, approved });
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
    const result = await api.readConversation(id);
    // They may have moved on, or started talking, while it loaded.
    if (this.state.conversationId !== id || this.turn) return;
    if (!result.ok) return this.set({ notice: result.message });
    this.set({ messages: result.data.messages.map(fromSaved) });
  }

  dismissNotice(): void {
    this.set({ notice: null });
  }

  private finished(done: Extract<Incoming, { type: 'turn.done' }>): void {
    if (this.turn?.id === done.turnId) {
      this.turn = null;
      this.set({ thinking: false });
      // What it did along the way, and anything new, comes from here.
      void this.sync();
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
    const reply = (ok: boolean, result: string) => {
      const answer = { type: 'tool.result', callId: call.callId, ok, result };
      void (call.requestedBy ? this.send(answer) : this.advance(answer));
    };
    const task = browserTask(call.name, call.args);
    if (!task) return reply(false, CANNOT);

    // `noopener` would make this return null either way, and hide a refusal.
    const tab = window.open(task.url, '_blank');
    if (tab) tab.opener = null;
    // The button stays either way: it is also how to get back to it.
    const key = this.turn && !call.requestedBy ? `${this.turn.id}:ASSISTANT` : null;
    if (key) this.edit(key, (m) => ({ ...m, links: [...m.links, task] }));
    else {
      this.set({
        messages: [...this.state.messages, { ...blank(crypto.randomUUID(), 'ASSISTANT', `From ${call.requestedBy ?? 'another device'}`), links: [task] }],
      });
    }
    reply(true, tab ? opened(task.label) : waiting(task.label));
  }

  // ── Voice ──

  /** Tapped to talk. */
  async startVoice(): Promise<void> {
    if (this.state.connection !== 'online' || this.state.voice === 'on' || this.state.voice === 'starting') return;
    this.speaker.unlock();
    this.set({ notice: null, hearing: '' });
    if (this.state.voice === 'waiting' && this.listener) {
      this.set({ voice: 'on' });
      return this.stayAwake();
    }
    this.set({ voice: 'starting' });
    if (!(await this.listen())) return;
    this.set({ voice: 'on' });
    this.stayAwake();
  }

  /** Tapped to stop talking. */
  endVoice(): void {
    if (this.state.wake && this.listener) this.rest();
    else this.stopVoice();
  }

  /** Turns the microphone off altogether. */
  stopVoice(): void {
    const listener = this.listener;
    this.listener = null;
    listener?.stop();
    this.rest();
    this.set({ voice: 'off' });
  }

  setWake(on: boolean): void {
    if (this.state.wake === null) return;
    localStorage.setItem(WAKE, on ? 'on' : 'off');
    this.set({ wake: on });
    if (!on && this.state.voice === 'waiting') return this.stopVoice();
    this.speaker.unlock();
    if (on && this.state.voice === 'off') void this.wait();
    this.stayAwake();
  }

  /** Browsers play no sound until the page has been clicked. */
  readonly unlockSound = () => this.speaker.unlock();

  /** On opening the page: only where the microphone was already allowed, so nothing asks unprompted. */
  private async waitIfAllowed(): Promise<void> {
    if (!this.state.wake) return;
    const permission = await navigator.permissions.query({ name: 'microphone' as PermissionName }).catch(() => null);
    if (permission?.state === 'granted' && !this.closed && this.state.voice === 'off') await this.wait();
  }

  private async wait(): Promise<void> {
    if (this.listener || !this.state.config.enabled || !this.state.config.ready) return;
    this.set({ voice: 'waiting' });
    await this.listen();
  }

  private async listen(): Promise<boolean> {
    this.listener?.stop();
    const failed = (problem: string) => {
      const waiting = this.state.voice === 'waiting';
      this.stopVoice();
      if (!waiting || problem === MIC_REFUSED || problem === NO_MIC) return this.set({ notice: problem });
      // Its speech service was out of reach for a moment. Nobody was talking.
      setTimeout(() => {
        if (!this.closed && this.state.wake && this.state.voice === 'off') void this.wait();
      }, RETRY_MS);
    };
    const listener = new Listener(this.state.config.language, {
      partial: (text) => this.heardPartial(text),
      final: (text) => this.heardFinal(text),
      failed,
    });
    this.listener = listener;
    try {
      await listener.start();
    } catch (error) {
      if (this.listener === listener) failed(error instanceof Error ? error.message : 'The microphone could not be opened.');
      return false;
    }
    return this.listener === listener;
  }

  private wakeUp(): void {
    this.woken = true;
    this.speaker.chime();
    this.set({ voice: 'on', notice: navigator.userActivation?.hasBeenActive === false ? 'Click anywhere on this page once, so the answer can be heard.' : null });
    this.stayAwake();
  }

  /** Stops talking and answering, and leaves the microphone as it is. */
  private rest(): void {
    if (this.sleep) clearTimeout(this.sleep);
    this.woken = false;
    if (this.speaker.speaking || (this.turn?.speak && this.state.voice === 'on')) this.interrupt();
    this.set({ voice: 'waiting', hearing: '' });
  }

  private stayAwake(): void {
    if (this.sleep) clearTimeout(this.sleep);
    this.sleep = null;
    if (this.state.voice !== 'on' || !this.state.wake) return;
    this.sleep = setTimeout(() => {
      if (this.speaker.speaking || this.turn) this.stayAwake();
      else this.rest();
    }, SLEEP_MS);
  }

  private get mayBeEcho(): boolean {
    return this.speaker.speaking || performance.now() - this.quietAt < ECHO_MS;
  }

  private heardPartial(text: string): void {
    if (!this.listener) return;
    // Until it hears its name, nothing it hears is kept, shown or sent.
    const named = afterName(text, this.state.config.assistantName);
    if (this.state.voice === 'waiting') {
      if (named === null) return;
      this.wakeUp();
    }
    if (this.mayBeEcho && isEcho(text, this.speaker.spoken)) return;
    this.stayAwake();
    this.set({ hearing: this.woken && named !== null ? named : text });
    if (this.speaker.speaking && !this.state.confirm && named !== null) return this.interrupt();
    // While it waits for a yes or no, the words may be that answer.
    if (this.speaker.speaking && !this.state.confirm && isBargeIn(text, this.speaker.spoken)) this.interrupt();
  }

  private heardFinal(text: string): void {
    if (!this.listener) return;
    const named = afterName(text, this.state.config.assistantName);
    if (this.state.voice === 'waiting') {
      if (named === null) return;
      this.wakeUp();
    }
    const woken = this.woken;
    this.woken = false;
    this.stayAwake();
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
    // Only the name: it is listening now, and there is nothing to answer yet.
    if (named === '') {
      if (this.turn || this.speaker.speaking) this.interrupt();
      return;
    }
    this.say(woken && named !== null ? named : text, 'voice');
  }
}

const blank = (key: string, role: ChatMessage['role'], text: string): ChatMessage => ({ key, id: null, role, text, actions: [], links: [] });
const fromSaved = (m: SavedMessage): ChatMessage => ({ key: m.id, id: m.id, role: m.role, text: m.content, actions: m.actions ?? [], links: [] });
