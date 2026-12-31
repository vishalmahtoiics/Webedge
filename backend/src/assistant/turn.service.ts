import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AssistantSettings } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { DevicePrincipal } from '../auth/device-token.service';
import {
  CAPABILITIES, CAPABILITY_BY_KEY, resolveCapability, toolSchema, type CapabilityOverrides,
} from './capabilities';
import { AssistantConversationsService, type ActionNote } from './conversations.service';
import { ASSISTANT_ENDPOINTS, type AssistantEndpoints } from './endpoints';
import { AnthropicSession } from './llm/anthropic.session';
import { OpenAiCompatibleSession } from './llm/openai-compatible.session';
import {
  AssistantUpstreamError, type ChatTurn, type LlmSession, type SessionInput, type Step, type ToolCall, type ToolOutcome, type ToolSpec,
} from './llm/types';
import type { DeviceCall, DeviceCallResult } from './live/hub';
import { systemPrompt, turnContext } from './prompt';
import { SentenceChunker } from './sentence-chunker';
import { AssistantSettingsService } from './settings.service';
import { SpeechService } from './speech/speech.service';
import { VoiceOut, heardText, type VoiceSink } from './speech/voice-out';
import { AssistantUsageService } from './usage.service';

/** A reply that needs more than this has gone wrong, not deep. */
const MAX_STEPS = 10;

export interface TurnSink extends VoiceSink {
  started(turn: { conversationId: string; userMessageId: string }): void;
  delta(text: string): void;
  notice(message: string): void;
  confirm(request: { capability: string; summary: string }): Promise<boolean>;
  callDevice(target: string | null, call: Omit<DeviceCall, 'requestedBy'>): Promise<DeviceCallResult>;
  otherDevices(): string[];
}

export type TurnRequest = {
  principal: DevicePrincipal;
  deviceName: string;
  timeZone: string | null;
  conversationId: string | null;
  text: string;
  mode: 'voice' | 'text';
  /** Whether to speak the reply. */
  speak: boolean;
  signal: AbortSignal;
  sink: TurnSink;
};

export type TurnResult = {
  conversationId: string;
  messageId: string | null;
  text: string;
  /** The reply as it was spoken, so an interruption can be cut to what was heard. */
  pieces: string[];
};

/** Set as the abort reason when someone speaks over a reply. */
export class Interrupted extends Error {
  constructor(readonly heard: number | null) {
    super('interrupted');
  }
}

@Injectable()
export class AssistantTurnService {
  private readonly logger = new Logger(AssistantTurnService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AssistantSettingsService,
    private readonly conversations: AssistantConversationsService,
    private readonly speech: SpeechService,
    private readonly usage: AssistantUsageService,
    @Inject(ASSISTANT_ENDPOINTS) private readonly endpoints: AssistantEndpoints,
  ) {}

  async run(request: TurnRequest): Promise<TurnResult> {
    const { principal, sink, signal } = request;
    const settings = await this.requireEnabled();
    if (settings.dailyTurnLimit !== null && (await this.usage.turnsToday(principal.userId)) >= settings.dailyTurnLimit) {
      throw new AssistantUpstreamError('The daily limit set in the panel has been reached.', 'rate');
    }

    const existing = request.conversationId
      ? await this.conversations.owned(principal, request.conversationId)
      : null;
    // Continuing a transcript as a chat would put other people's words in the
    // owner's mouth, so a transcript always starts a new one.
    const conversation = existing?.kind === 'CHAT'
      ? existing
      : await this.conversations.create(principal, {
          kind: 'CHAT',
          title: request.text.replace(/\s+/g, ' ').slice(0, 60),
          deviceId: principal.deviceId,
        });

    const [persona, context, history] = await Promise.all([
      this.settings.personaFor(principal.userId, settings),
      this.context(request, conversation.id),
      this.history(conversation.id, settings.historyMessages),
    ]);
    const userMessage = await this.conversations.addMessage(principal, {
      conversationId: conversation.id,
      role: 'USER',
      content: request.text,
      inputMode: request.mode,
    });
    sink.started({ conversationId: conversation.id, userMessageId: userMessage.id });

    const overrides = this.settings.overrides(settings);
    const session = await this.session(settings, {
      system: systemPrompt(settings, persona),
      history: [
        ...history.turns,
        {
          role: 'user',
          content: `${turnContext({ ...context, lastActions: history.lastActions })}\n\n${request.text}`,
        },
      ],
      tools: this.tools(overrides, sink.otherDevices()),
      signal,
    });

    const voice = request.speak ? await this.voice(settings, request) : null;
    const chunker = new SentenceChunker();
    const actions: ActionNote[] = [];
    let text = '';

    try {
      let outcomes: ToolOutcome[] | undefined;
      for (let step = 0; ; step++) {
        const result = await this.step(session, settings, principal, outcomes, (delta) => {
          text += delta;
          sink.delta(delta);
          for (const piece of chunker.push(delta)) voice?.push(piece);
        });
        // Said before the tool runs: "Opening YouTube" is no use afterwards.
        for (const piece of chunker.flush()) voice?.push(piece);

        if (result.stop === 'refused' && !text) {
          text = "Sorry, that's not something I can help with.";
          sink.delta(text);
          voice?.push(text);
        }
        if (result.stop !== 'tools') break;
        if (step + 1 >= MAX_STEPS) {
          sink.notice('Stopped: this was taking too many steps.');
          break;
        }

        outcomes = [];
        // One at a time: two approvals at once is one approval nobody read.
        for (const call of result.toolCalls) {
          signal.throwIfAborted();
          outcomes.push(await this.runTool(call, request, conversation.id, overrides, actions));
        }
        if (text && !/\s$/.test(text)) {
          text += ' ';
          sink.delta(' ');
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        if (text.trim()) await this.save(principal, conversation.id, text, actions, false);
        throw error;
      }
      const heard = signal.reason instanceof Interrupted ? signal.reason.heard : null;
      const said = voice && heard !== null ? heardText(voice.pieces, heard) : text;
      const messageId = await this.save(principal, conversation.id, said, actions, true);
      return { conversationId: conversation.id, messageId, text: said, pieces: voice?.pieces ?? [] };
    }

    const messageId = await this.save(principal, conversation.id, text, actions, false);
    await voice?.finished();
    return { conversationId: conversation.id, messageId, text: text.trim(), pieces: voice?.pieces ?? [] };
  }

  /** One request with no tools and no voice: summaries, nearby replies, key tests. */
  async complete(
    principal: { userId: string; deviceId?: string },
    input: { system: string; prompt: string; signal: AbortSignal; onText?: (delta: string) => void },
  ): Promise<string> {
    const settings = await this.requireEnabled();
    const session = await this.session(settings, {
      system: input.system,
      history: [{ role: 'user', content: input.prompt }],
      tools: [],
      signal: input.signal,
    });
    const step = await this.step(session, settings, principal, undefined, input.onText ?? (() => undefined));
    return step.text.trim();
  }

  async voice(
    settings: AssistantSettings,
    request: { principal: DevicePrincipal; sink: VoiceSink & { notice(message: string): void }; signal: AbortSignal },
  ): Promise<VoiceOut> {
    const { principal, sink, signal } = request;
    const persona = await this.settings.personaFor(principal.userId, settings);
    const key = AssistantSettingsService.usesCloudVoice(settings, persona) ? await this.settings.key('ELEVENLABS') : null;

    const onFailure = (error: unknown) => {
      this.usage.record({ adminUserId: principal.userId, deviceId: principal.deviceId, kind: 'TTS', model: settings.ttsModel, ok: false });
      sink.notice(`${error instanceof AssistantUpstreamError ? error.message : 'The voice service failed.'} Using the device voice.`);
    };
    if (!key || !persona?.voiceId) return new VoiceOut(sink, null, signal, onFailure);

    const { voiceId, stability, style, speed } = persona;
    return new VoiceOut(
      sink,
      async (text, previousText) => {
        const audio = await this.speech.speak({
          apiKey: key.apiKey, model: settings.ttsModel, voiceId, text, previousText, stability, style, speed, signal,
        });
        this.usage.record({
          adminUserId: principal.userId, deviceId: principal.deviceId, kind: 'TTS', model: settings.ttsModel, characters: text.length,
        });
        return audio;
      },
      signal,
      onFailure,
    );
  }

  private async requireEnabled(): Promise<AssistantSettings> {
    const settings = await this.settings.get();
    if (!settings.enabled) throw new AssistantUpstreamError('The assistant is switched off in the panel.', 'request');
    return settings;
  }

  private async session(
    settings: AssistantSettings,
    input: Pick<SessionInput, 'system' | 'history' | 'tools' | 'signal'>,
  ): Promise<LlmSession> {
    const key = await this.settings.key(settings.llmProvider);
    if (!key) throw new AssistantUpstreamError('No AI key has been added yet. Add one in the panel under AI Assistant.', 'credential');
    const full: SessionInput = {
      ...input,
      ...key,
      model: settings.model,
      effort: settings.effort,
      maxOutputTokens: settings.maxOutputTokens,
    };
    return settings.llmProvider === 'ANTHROPIC'
      ? new AnthropicSession({ ...full, baseUrl: this.endpoints.anthropic })
      : new OpenAiCompatibleSession(full);
  }

  private async step(
    session: LlmSession,
    settings: AssistantSettings,
    principal: { userId: string; deviceId?: string },
    outcomes: ToolOutcome[] | undefined,
    onText: (delta: string) => void,
  ): Promise<Step> {
    const who = { adminUserId: principal.userId, deviceId: principal.deviceId ?? null, kind: 'LLM' as const };
    try {
      const step = await session.next(onText, outcomes);
      this.usage.record({ ...who, model: step.model, ...step.usage });
      return step;
    } catch (error) {
      this.usage.record({ ...who, model: settings.model, ok: false });
      if (!(error instanceof AssistantUpstreamError) && !(error instanceof Error && error.name.includes('Abort'))) {
        this.logger.warn(`Assistant step failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      throw error;
    }
  }

  private tools(overrides: CapabilityOverrides, otherDevices: string[]): ToolSpec[] {
    return CAPABILITIES.filter((c) => resolveCapability(c, overrides).enabled).map((c) => ({
      name: c.key,
      description: c.description,
      schema: toolSchema(c, otherDevices),
    }));
  }

  private async runTool(
    call: ToolCall,
    request: TurnRequest,
    conversationId: string,
    overrides: CapabilityOverrides,
    actions: ActionNote[],
  ): Promise<ToolOutcome> {
    const fail = (content: string): ToolOutcome => ({ id: call.id, content, isError: true });

    const capability = CAPABILITY_BY_KEY.get(call.name);
    const state = capability && resolveCapability(capability, overrides);
    if (!capability || !state?.enabled) return fail('That is not available.');

    const raw = (call.input ?? {}) as Record<string, unknown>;
    const { on_device: target, ...rest } = raw;
    const parsed = capability.input.safeParse(typeof call.input === 'object' ? rest : call.input);
    if (!parsed.success) return fail(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const args = parsed.data as Record<string, unknown>;

    const { principal, sink, signal } = request;
    const onDevice = typeof target === 'string' && target ? target : null;
    const summary = capability.summary(args) + (onDevice ? ` (on ${onDevice})` : '');

    if (state.confirm) {
      const approved = await sink.confirm({ capability: capability.key, summary });
      signal.throwIfAborted();
      if (!approved) {
        actions.push({ name: capability.key, summary, outcome: 'declined' });
        return fail('They declined. Do not do this unless they ask again.');
      }
    }

    if (capability.key === 'remember') {
      await this.conversations.remember(principal.userId, String(args.fact));
      actions.push({ name: capability.key, summary, outcome: 'done' });
      return { id: call.id, content: 'Saved.', isError: false };
    }
    if (capability.key === 'recall_conversations') {
      const found = await this.conversations.search(principal.userId, String(args.query), conversationId);
      return { id: call.id, content: found.length > 0 ? JSON.stringify(found) : 'Nothing found.', isError: false };
    }

    const result = await sink.callDevice(onDevice, { name: capability.key, args, approved: state.confirm });
    signal.throwIfAborted();
    actions.push({ name: capability.key, summary, outcome: result.ok ? 'done' : 'failed' });
    return { id: call.id, content: result.result.slice(0, 20_000), isError: !result.ok };
  }

  private async save(
    principal: DevicePrincipal,
    conversationId: string,
    text: string,
    actions: ActionNote[],
    interrupted: boolean,
  ): Promise<string | null> {
    if (!text.trim() && actions.length === 0) return null;
    const message = await this.conversations.addMessage(principal, {
      conversationId,
      role: 'ASSISTANT',
      content: text.trim(),
      interrupted,
      ...(actions.length > 0 ? { actions } : {}),
    });
    return message.id;
  }

  private async history(conversationId: string, take: number): Promise<{ turns: ChatTurn[]; lastActions: string[] }> {
    const rows = await this.prisma.assistantMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'desc' },
      take,
    });
    rows.reverse();
    const last = rows[rows.length - 1];
    const lastActions = last?.role === 'ASSISTANT' && Array.isArray(last.actions)
      ? (last.actions as unknown as ActionNote[]).map((a) => `${a.summary} (${a.outcome})`)
      : [];

    const turns = rows
      .filter((r) => r.content.trim())
      .map((r): ChatTurn => ({
        role: r.role === 'USER' ? 'user' : 'assistant',
        // The person's next words are a reaction to being cut in on.
        content: r.interrupted ? `${r.content} (they interrupted you here)` : r.content,
      }));
    while (turns[0]?.role === 'assistant') turns.shift();
    return { turns, lastActions };
  }

  private async context(request: TurnRequest, conversationId: string) {
    const { principal } = request;
    const [profile, memories, recent] = await Promise.all([
      this.prisma.assistantProfile.findUnique({ where: { adminUserId: principal.userId } }),
      this.conversations.memories(principal.userId, 60),
      this.prisma.assistantConversation.findMany({
        where: { adminUserId: principal.userId, kind: 'CHAT', id: { not: conversationId } },
        orderBy: { lastMessageAt: 'desc' },
        take: 6,
        select: { title: true },
      }),
    ]);
    return {
      now: new Date(),
      timeZone: request.timeZone,
      deviceName: request.deviceName,
      personName: profile?.preferredName ?? null,
      memories: memories.map((m) => m.content).reverse(),
      recentTitles: recent.map((c) => c.title),
      spoken: request.speak,
    };
  }
}
