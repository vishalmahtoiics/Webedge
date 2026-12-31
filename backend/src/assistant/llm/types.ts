import type { AssistantCredentialKind } from '@prisma/client';

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type ToolSpec = { name: string; description: string; schema: Record<string, unknown> };

export type ToolCall = { id: string; name: string; input: unknown };
export type ToolOutcome = { id: string; content: string; isError: boolean };

export type StepUsage = { inputTokens: number; cachedTokens: number; outputTokens: number };

export type Step = {
  text: string;
  toolCalls: ToolCall[];
  /** 'tools' only when the calls are complete and may be run. */
  stop: 'end' | 'tools' | 'length' | 'refused';
  model: string;
  usage: StepUsage;
};

export type SessionInput = {
  apiKey: string;
  baseUrl?: string;
  model: string;
  effort: string | null;
  maxOutputTokens: number;
  system: string;
  history: ChatTurn[];
  tools: ToolSpec[];
  signal: AbortSignal;
};

/**
 * One reply in progress.
 *
 * Stateful because each provider keeps its own message format between steps,
 * and what it returned has to go back to it unchanged. Nothing outside the
 * adapter sees that format; a finished reply is stored as plain text.
 */
export interface LlmSession {
  next(onText: (delta: string) => void, outcomes?: ToolOutcome[]): Promise<Step>;
}

/** A failure whose message is safe to show, and says what to do about it. */
export class AssistantUpstreamError extends Error {
  constructor(
    message: string,
    readonly reason: 'credential' | 'rate' | 'request' | 'unavailable',
  ) {
    super(message);
  }
}

export type LlmProvider = Exclude<AssistantCredentialKind, 'ELEVENLABS'>;
