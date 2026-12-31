import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import WebSocket, { type RawData } from 'ws';
import { z } from 'zod/v4';
import { AppError } from '../../common/errors';
import type { DevicePrincipal } from '../../auth/device-token.service';
import { AssistantUpstreamError } from '../llm/types';
import { isAddressed, speakerLabel, type AssistantNearbyService } from '../nearby.service';
import { systemPrompt } from '../prompt';
import { SentenceChunker } from '../sentence-chunker';
import type { AssistantConversationsService } from '../conversations.service';
import type { AssistantDevicesService } from '../devices.service';
import type { AssistantSettingsService } from '../settings.service';
import { Transcriber, type TranscriptSegment } from '../speech/transcriber';
import { TTS_SAMPLE_RATE } from '../speech/speech.service';
import { heardText, type VoiceSink } from '../speech/voice-out';
import { Interrupted, type AssistantTurnService, type TurnSink } from '../turn.service';
import type { AssistantUsageService } from '../usage.service';
import type { AssistantHub, DeviceCall, DeviceCallResult, DeviceLink } from './hub';

/** Long enough to read a message before approving it. */
const CONFIRM_MS = 60_000;
/** Opening an app and pressing Send in it can take a slow device a while. */
const CALL_MS = 45_000;
const PING_MS = 25_000;
/** Unsent audio past this means the network cannot keep up. */
const MAX_BUFFERED = 4 * 1024 * 1024;

const text = (max: number) => z.string().trim().min(1).max(max);
const id = z.uuid();

const Incoming = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    timeZone: z.string().max(60).optional(),
    permissions: z.record(z.string().max(60), z.boolean()).optional(),
    osVersion: z.string().max(40).optional(),
    appVersion: z.string().max(40).optional(),
  }),
  z.object({
    type: z.literal('user.message'),
    turnId: id,
    conversationId: id.nullish(),
    text: text(16_000),
    mode: z.enum(['voice', 'text']),
    speak: z.boolean(),
  }),
  /** `heard` is the last sentence that had started playing; -1 for none. */
  z.object({ type: z.literal('turn.cancel'), turnId: id, heard: z.number().int().min(-1).optional() }),
  z.object({ type: z.literal('confirm.result'), callId: id, approved: z.boolean() }),
  z.object({ type: z.literal('tool.result'), callId: id, ok: z.boolean(), result: z.string().max(60_000) }),
  z.object({ type: z.literal('listen.start') }),
  z.object({ type: z.literal('listen.stop') }),
  /** `consent` must be true: the person confirmed that everyone present agreed. */
  z.object({ type: z.literal('nearby.start'), consent: z.literal(true) }),
  /** From the device's own recognizer, when it is the one listening. */
  z.object({ type: z.literal('nearby.said'), text: text(4_000) }),
  z.object({ type: z.literal('nearby.pause') }),
  z.object({ type: z.literal('nearby.resume') }),
  z.object({ type: z.literal('nearby.stop') }),
]);
type Incoming = z.infer<typeof Incoming>;

export type LiveServices = {
  hub: AssistantHub;
  devices: AssistantDevicesService;
  settings: AssistantSettingsService;
  conversations: AssistantConversationsService;
  turns: AssistantTurnService;
  nearby: AssistantNearbyService;
  usage: AssistantUsageService;
  speechWs: string;
  /** Re-read per message, so a revoked person or role stops at once. */
  verify: () => Promise<DevicePrincipal>;
};

type ActiveTurn = { id: string; abort: AbortController };
type Nearby = { conversationId: string; paused: boolean; cloud: boolean; replying: AbortController | null };

/** Everything one connected device is doing. */
export class LiveConnection implements DeviceLink {
  private readonly logger = new Logger(LiveConnection.name);
  private readonly confirms = new Map<string, (approved: boolean) => void>();
  private readonly calls = new Map<string, (result: DeviceCallResult) => void>();
  private readonly heartbeat: NodeJS.Timeout;
  private alive = true;
  private closed = false;
  private timeZone: string | null = null;
  private turn: ActiveTurn | null = null;
  /** Kept after a reply is complete: it is still being heard. */
  private lastReply: { turnId: string; messageId: string; pieces: string[] } | null = null;
  private transcriber: Transcriber | null = null;
  private nearby: Nearby | null = null;
  /** Messages are handled in the order they came, except by `handle`. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly socket: WebSocket,
    private principal: DevicePrincipal,
    readonly name: string,
    private readonly services: LiveServices,
  ) {
    socket.on('message', (data, isBinary) => {
      if (isBinary) this.transcriber?.audio(toBuffer(data));
      else this.receive(String(data));
    });
    socket.on('pong', () => (this.alive = true));
    socket.on('close', () => this.dispose());
    socket.on('error', () => this.dispose());

    this.heartbeat = setInterval(() => {
      if (!this.alive) return void socket.terminate();
      this.alive = false;
      socket.ping();
    }, PING_MS);
    this.heartbeat.unref();
  }

  get deviceId(): string {
    return this.principal.deviceId;
  }
  get ownerId(): string {
    return this.principal.userId;
  }

  async start(): Promise<void> {
    this.services.hub.add(this);
    await this.services.devices.seen(this.deviceId);
    await this.sendConfig('ready');
  }

  // ── DeviceLink ──

  send(message: Record<string, unknown>): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  call(call: DeviceCall): Promise<DeviceCallResult> {
    return this.ask(this.calls, CALL_MS, { ok: false, result: 'The device did not answer in time.' }, (callId) =>
      this.send({ type: 'tool.call', callId, ...call }),
    );
  }

  refreshConfig(): void {
    void this.sendConfig('config').catch(() => undefined);
  }

  refreshDevices(): void {
    void this.services.devices
      .listOwn(this.principal)
      .then((devices) => this.send({ type: 'devices', devices, thisDeviceId: this.deviceId }))
      .catch(() => undefined);
  }

  close(reason: string): void {
    this.send({ type: 'closing', reason });
    this.socket.close(reason === 'revoked' ? 4401 : 4000, reason);
    this.dispose();
  }

  // ── Incoming ──

  private receive(raw: string): void {
    let parsed: ReturnType<typeof Incoming.safeParse>;
    try {
      parsed = Incoming.safeParse(JSON.parse(raw));
    } catch {
      return this.problem('INVALID_REQUEST', 'That message could not be read.');
    }
    if (!parsed.success) return this.problem('INVALID_REQUEST', 'That message was not understood.');
    const message = parsed.data;

    // Answers and interruptions go straight through: the work they are for is
    // what the queue is waiting on.
    if (message.type === 'confirm.result') return void this.settle(this.confirms, message.callId, message.approved);
    if (message.type === 'tool.result') {
      return void this.settle(this.calls, message.callId, { ok: message.ok, result: message.result });
    }
    if (message.type === 'turn.cancel') return void this.cancel(message.turnId, message.heard ?? null);

    this.queue = this.queue
      .then(async () => {
        if (this.closed) return;
        this.principal = await this.services.verify();
        await this.handle(message);
      })
      .catch((error: unknown) => {
        if (error instanceof AppError && error.code === 'UNAUTHENTICATED') return this.close('revoked');
        this.report(error);
      });
  }

  private async handle(message: Incoming): Promise<void> {
    switch (message.type) {
      case 'hello':
        this.timeZone = message.timeZone ?? null;
        await this.services.devices.seen(this.deviceId, {
          ...(message.permissions ? { permissions: message.permissions } : {}),
          ...(message.osVersion ? { osVersion: message.osVersion } : {}),
          ...(message.appVersion ? { appVersion: message.appVersion } : {}),
        });
        return;
      case 'user.message':
        // Not awaited: the queue has to stay free while a reply runs.
        void this.runTurn(message);
        return;
      case 'listen.start':
        return this.startListening(false);
      case 'listen.stop':
        return this.stopListening();
      case 'nearby.start':
        return this.startNearby();
      case 'nearby.said':
        if (this.nearby && !this.nearby.paused && !this.nearby.cloud) await this.heardNearby([{ speaker: null, text: message.text }]);
        return;
      case 'nearby.pause':
        if (!this.nearby) return;
        this.nearby.paused = true;
        this.nearby.replying?.abort();
        this.stopListening();
        return this.send({ type: 'nearby.state', state: 'paused' });
      case 'nearby.resume':
        if (!this.nearby) return;
        this.nearby.paused = false;
        if (this.nearby.cloud) await this.startListening(true);
        return this.send({ type: 'nearby.state', state: 'listening' });
      case 'nearby.stop':
        return this.stopNearby();
    }
  }

  // ── Replies ──

  private async runTurn(message: Extract<Incoming, { type: 'user.message' }>): Promise<void> {
    // New words always win over a reply in progress.
    this.turn?.abort.abort(new Interrupted(null));
    const turn: ActiveTurn = { id: message.turnId, abort: new AbortController() };
    this.turn = turn;
    this.lastReply = null;
    const live = () => !turn.abort.signal.aborted;

    const sink: TurnSink = {
      ...this.voiceSink(turn.id, turn.abort.signal),
      started: (t) => this.send({ type: 'turn.started', turnId: turn.id, ...t }),
      delta: (delta) => live() && this.send({ type: 'turn.delta', turnId: turn.id, text: delta }),
      notice: (notice) => this.send({ type: 'notice', message: notice }),
      confirm: (request) =>
        this.ask(this.confirms, CONFIRM_MS, false, (callId) =>
          this.send({ type: 'confirm.request', turnId: turn.id, callId, ...request, expiresInMs: CONFIRM_MS }),
          turn.abort.signal,
          (callId) => this.send({ type: 'confirm.withdrawn', callId }),
        ),
      callDevice: (target, call) => this.callOn(target, call),
      otherDevices: () => this.others().map((l) => l.name),
    };

    try {
      const result = await this.services.turns.run({
        principal: this.principal,
        deviceName: this.name,
        timeZone: this.timeZone,
        conversationId: message.conversationId ?? null,
        text: message.text,
        mode: message.mode,
        speak: message.speak,
        signal: turn.abort.signal,
        sink,
      });
      if (live() && result.messageId) {
        this.lastReply = { turnId: turn.id, messageId: result.messageId, pieces: result.pieces };
      }
      this.send({
        type: 'turn.done',
        turnId: turn.id,
        conversationId: result.conversationId,
        messageId: result.messageId,
        text: result.text,
        interrupted: !live(),
      });
    } catch (error) {
      if (live()) this.report(error, turn.id);
    } finally {
      if (this.turn === turn) this.turn = null;
    }
  }

  private async cancel(turnId: string, heard: number | null): Promise<void> {
    if (this.turn?.id === turnId) {
      this.turn.abort.abort(new Interrupted(heard));
      return;
    }
    const last = this.lastReply;
    if (last?.turnId !== turnId || heard === null || heard >= last.pieces.length - 1) return;
    this.lastReply = null;
    await this.services.conversations
      .interrupt(this.principal, last.messageId, heardText(last.pieces, heard))
      .catch(() => undefined); // deleted meanwhile
  }

  private others(): DeviceLink[] {
    return this.services.hub.ofOwner(this.ownerId).filter((l) => l !== this);
  }

  private async callOn(target: string | null, call: Omit<DeviceCall, 'requestedBy'>): Promise<DeviceCallResult> {
    if (!target) return this.call({ ...call, requestedBy: null });
    const link = this.others().find((l) => l.name === target);
    if (!link) return { ok: false, result: `${target} is not connected right now.` };
    return link.call({ ...call, requestedBy: this.name });
  }

  /**
   * Audio goes as binary frames, [turn hash: 4 bytes][sentence: 2 bytes][PCM],
   * so a frame from a reply that was just interrupted is recognized and dropped.
   */
  private voiceSink(turnId: string, signal: AbortSignal): VoiceSink {
    const head = Buffer.from(turnId.replace(/-/g, '').slice(0, 8), 'hex');
    return {
      speak: (index, piece) => this.send({ type: 'speak', turnId, index, text: piece }),
      audioBegin: (index, piece) => this.send({ type: 'audio.begin', turnId, index, text: piece, sampleRate: TTS_SAMPLE_RATE }),
      audio: (index, chunk) => {
        if (signal.aborted || this.socket.readyState !== WebSocket.OPEN) return;
        if (this.socket.bufferedAmount > MAX_BUFFERED) return void this.socket.terminate();
        const header = Buffer.alloc(6);
        head.copy(header);
        header.writeUInt16BE(index, 4);
        this.socket.send(Buffer.concat([header, chunk]), { binary: true });
      },
      audioEnd: (index) => this.send({ type: 'audio.end', turnId, index }),
    };
  }

  // ── Listening ──

  private async startListening(diarize: boolean): Promise<void> {
    this.stopListening();
    const settings = await this.services.settings.get();
    const key = settings.sttEngine === 'CLOUD' ? await this.services.settings.key('ELEVENLABS') : null;
    if (!key) throw new AssistantUpstreamError('Cloud listening is not set up in the panel.', 'credential');

    const transcriber: Transcriber = new Transcriber(
      { url: this.services.speechWs, apiKey: key.apiKey, model: settings.sttModel, language: settings.language, diarize },
      {
        partial: (partial) => this.send({ type: 'heard.partial', text: partial }),
        final: (segments) => {
          if (this.nearby) void this.heardNearby(segments).catch((e: unknown) => this.report(e));
          else this.send({ type: 'heard.final', text: segments.map((s) => s.text).join(' ') });
        },
        merged: (from, to) => void this.mergeSpeakers(from, to),
        closed: (problem) => {
          if (transcriber.seconds > 0) {
            this.services.usage.record({
              adminUserId: this.ownerId, deviceId: this.deviceId, kind: 'STT', model: settings.sttModel,
              audioSeconds: transcriber.seconds, ok: problem === null,
            });
          }
          if (this.transcriber !== transcriber) return;
          this.transcriber = null;
          this.send({ type: 'listen.stopped', problem });
        },
      },
    );
    this.transcriber = transcriber;
    this.send({ type: 'listen.started' });
  }

  private stopListening(): void {
    const current = this.transcriber;
    this.transcriber = null;
    current?.close();
  }

  // ── Nearby conversations ──

  private async startNearby(): Promise<void> {
    const settings = await this.services.settings.get();
    if (!settings.enabled || !settings.nearbyEnabled) {
      throw new AssistantUpstreamError('Nearby conversations are switched off in the panel.', 'request');
    }
    if (this.nearby) await this.stopNearby();

    const now = new Date();
    const conversation = await this.services.conversations.create(this.principal, {
      kind: 'NEARBY',
      title: `Nearby, ${new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: safeZone(this.timeZone) }).format(now)}`,
      deviceId: this.deviceId,
      consentAt: now,
    });
    const cloud = settings.sttEngine === 'CLOUD' && (await this.services.settings.key('ELEVENLABS')) !== null;
    this.nearby = { conversationId: conversation.id, paused: false, cloud, replying: null };
    if (cloud) await this.startListening(true);
    this.send({ type: 'nearby.started', conversationId: conversation.id, cloud });
  }

  private async heardNearby(segments: TranscriptSegment[]): Promise<void> {
    const nearby = this.nearby;
    // What was already being transcribed when they pressed pause is dropped.
    if (!nearby || nearby.paused) return;

    for (const segment of segments) {
      const saved = await this.services.conversations.addMessage(this.principal, {
        conversationId: nearby.conversationId, role: 'USER', content: segment.text, speaker: segment.speaker, inputMode: 'voice',
      });
      this.send({ type: 'nearby.segment', id: saved.id, speaker: segment.speaker, text: segment.text });
    }
    const settings = await this.services.settings.get();
    const addressed = segments.find((s) => isAddressed(s.text, [settings.assistantName, ...settings.nameAliases]));
    if (addressed && !nearby.replying) void this.replyNearby(nearby, addressed);
  }

  private async replyNearby(nearby: Nearby, to: TranscriptSegment): Promise<void> {
    const abort = new AbortController();
    nearby.replying = abort;
    const turnId = randomUUID();
    try {
      const settings = await this.services.settings.get();
      const persona = await this.services.settings.personaFor(this.ownerId, settings);
      const transcript = await this.services.nearby.transcript(nearby.conversationId);
      const voice = await this.services.turns.voice(settings, {
        principal: this.principal,
        signal: abort.signal,
        sink: { ...this.voiceSink(turnId, abort.signal), notice: (m) => this.send({ type: 'notice', message: m }) },
      });
      this.send({ type: 'turn.started', turnId, conversationId: nearby.conversationId });
      const chunker = new SentenceChunker();
      const reply = await this.services.turns.complete(this.principal, {
        system: systemPrompt(settings, persona, true),
        prompt: `<transcript>\n${transcript}\n</transcript>\n\n${speakerLabel(to.speaker)} just said to you: ${to.text}`,
        signal: abort.signal,
        onText: (delta) => {
          this.send({ type: 'turn.delta', turnId, text: delta });
          for (const piece of chunker.push(delta)) voice.push(piece);
        },
      });
      for (const piece of chunker.flush()) voice.push(piece);
      if (reply) {
        await this.services.conversations.addMessage(this.principal, {
          conversationId: nearby.conversationId, role: 'ASSISTANT', content: reply,
        });
      }
      await voice.finished();
      this.send({ type: 'turn.done', turnId, conversationId: nearby.conversationId, text: reply, interrupted: false });
    } catch (error) {
      if (!abort.signal.aborted) this.report(error, turnId);
    } finally {
      nearby.replying = null;
    }
  }

  private async mergeSpeakers(from: string, to: string): Promise<void> {
    if (!this.nearby) return;
    await this.services.nearby.rename(this.nearby.conversationId, from, to).catch(() => undefined);
    this.send({ type: 'nearby.merged', from, to });
  }

  private async stopNearby(): Promise<void> {
    const nearby = this.nearby;
    if (!nearby) return;
    this.nearby = null;
    nearby.replying?.abort();
    this.stopListening();
    await this.services.nearby.end(this.principal, nearby.conversationId);
    this.send({ type: 'nearby.stopped', conversationId: nearby.conversationId });
  }

  // ── Plumbing ──

  private async sendConfig(type: 'ready' | 'config'): Promise<void> {
    this.send({ type, deviceId: this.deviceId, config: await this.services.settings.deviceConfig(this.principal) });
  }

  /** Sends a question and waits; `otherwise` if nobody answers in time. */
  private ask<T>(
    waiting: Map<string, (value: T) => void>,
    timeoutMs: number,
    otherwise: T,
    send: (callId: string) => void,
    signal?: AbortSignal,
    onAbandoned?: (callId: string) => void,
  ): Promise<T> {
    if (this.closed || signal?.aborted) return Promise.resolve(otherwise);
    const callId = randomUUID();
    return new Promise<T>((resolve) => {
      const finish = (value: T) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abandon);
        waiting.delete(callId);
        resolve(value);
      };
      const abandon = () => {
        onAbandoned?.(callId);
        finish(otherwise);
      };
      const timer = setTimeout(abandon, timeoutMs);
      signal?.addEventListener('abort', abandon, { once: true });
      waiting.set(callId, finish);
      send(callId);
    });
  }

  private settle<T>(waiting: Map<string, (value: T) => void>, callId: string, value: T): void {
    waiting.get(callId)?.(value);
  }

  private report(error: unknown, turnId?: string): void {
    if (error instanceof AssistantUpstreamError) {
      return this.problem(error.reason === 'rate' ? 'RATE_LIMITED' : 'OPERATION_FAILED', error.message, turnId);
    }
    if (error instanceof AppError) return this.problem(error.code, error.message, turnId);
    this.logger.error('Assistant connection error', error instanceof Error ? error.stack : String(error));
    this.problem('OPERATION_FAILED', "Something went wrong. Try again in a moment.", turnId);
  }

  private problem(code: string, message: string, turnId?: string): void {
    this.send({ type: 'error', code, message, ...(turnId ? { turnId } : {}) });
  }

  private dispose(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.turn?.abort.abort(new Interrupted(null));
    for (const finish of [...this.confirms.values()]) finish(false);
    for (const finish of [...this.calls.values()]) finish({ ok: false, result: 'The device disconnected.' });
    const nearby = this.nearby;
    this.nearby = null;
    nearby?.replying?.abort();
    this.stopListening();
    // Losing the connection ends a transcript; it never carries on unseen.
    if (nearby) void this.services.nearby.end(this.principal, nearby.conversationId).catch(() => undefined);
    this.services.hub.remove(this);
    void this.services.devices.seen(this.deviceId).catch(() => undefined);
  }
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  return Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
}

function safeZone(timeZone: string | null): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timeZone ?? 'UTC' });
    return timeZone ?? 'UTC';
  } catch {
    return 'UTC';
  }
}
