import {
  AssistantUpstreamError,
  type LlmSession,
  type SessionInput,
  type Step,
  type ToolOutcome,
} from './types';

/**
 * Any service that speaks the chat-completions protocol.
 *
 * Written against the protocol rather than one vendor's SDK, because the point
 * of this option is that the address is the owner's choice.
 */
type WireCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type WireMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: WireCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

type WireChunk = {
  model?: string;
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null;
};

export class OpenAiCompatibleSession implements LlmSession {
  private readonly messages: WireMessage[];

  constructor(private readonly input: SessionInput) {
    this.messages = [{ role: 'system', content: input.system }, ...input.history];
  }

  async next(onText: (delta: string) => void, outcomes?: ToolOutcome[]): Promise<Step> {
    for (const o of outcomes ?? []) {
      this.messages.push({ role: 'tool', tool_call_id: o.id, content: o.isError ? `Error: ${o.content}` : o.content });
    }

    let response: Response;
    try {
      response = await fetch(`${(this.input.baseUrl ?? '').replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.input.apiKey}` },
        body: JSON.stringify({
          model: this.input.model,
          messages: this.messages,
          stream: true,
          stream_options: { include_usage: true },
          ...(this.input.tools.length > 0
            ? {
                tools: this.input.tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.schema },
                })),
              }
            : {}),
        }),
        signal: this.input.signal,
        redirect: 'error', // a redirect would carry the key somewhere nobody chose
      });
    } catch (error) {
      if (this.input.signal.aborted) throw error;
      throw new AssistantUpstreamError("The AI service couldn't be reached. Try again in a moment.", 'unavailable');
    }

    if (!response.ok || !response.body) throw await describe(response);

    let text = '';
    let finish: string | null = null;
    let model = this.input.model;
    const calls: Array<{ id: string; name: string; args: string }> = [];
    const usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };

    for await (const chunk of readEvents(response.body)) {
      model = chunk.model ?? model;
      const choice = chunk.choices?.[0];
      if (choice?.delta?.content) {
        text += choice.delta.content;
        onText(choice.delta.content);
      }
      for (const part of choice?.delta?.tool_calls ?? []) {
        const call = (calls[part.index] ??= { id: '', name: '', args: '' });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.name = part.function.name;
        call.args += part.function?.arguments ?? '';
      }
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (chunk.usage) {
        usage.cachedTokens = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
        usage.inputTokens = (chunk.usage.prompt_tokens ?? 0) - usage.cachedTokens;
        usage.outputTokens = chunk.usage.completion_tokens ?? 0;
      }
    }

    const complete = calls.filter((c) => c?.name);
    // Some services report "stop" on a turn that ends in tool calls.
    const wantsTools = complete.length > 0 && (finish === 'tool_calls' || finish === 'stop');
    this.messages.push({
      role: 'assistant',
      content: text || null,
      ...(wantsTools
        ? {
            tool_calls: complete.map((c) => ({
              id: c.id,
              type: 'function' as const,
              function: { name: c.name, arguments: c.args || '{}' },
            })),
          }
        : {}),
    });

    return {
      text,
      toolCalls: wantsTools ? complete.map((c) => ({ id: c.id, name: c.name, input: parse(c.args) })) : [],
      stop: wantsTools ? 'tools' : finish === 'length' ? 'length' : finish === 'content_filter' ? 'refused' : 'end',
      model,
      usage,
    };
  }
}

/** Invalid JSON becomes a value no tool schema accepts, so the model is told. */
function parse(raw: string): unknown {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return raw;
  }
}

async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<WireChunk> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        yield JSON.parse(data) as WireChunk;
      } catch {
        // A comment or keep-alive some gateways send as data.
      }
    }
  }
}

async function describe(response: Response): Promise<AssistantUpstreamError> {
  const detail = await response.text().catch(() => '');
  if (response.status === 401 || response.status === 403) {
    return new AssistantUpstreamError('The AI key was not accepted. Replace it in the panel under AI Assistant.', 'credential');
  }
  if (response.status === 429) {
    return new AssistantUpstreamError('The AI service is limiting requests. Try again in a moment.', 'rate');
  }
  if (response.status >= 500) {
    return new AssistantUpstreamError("The AI service couldn't be reached. Try again in a moment.", 'unavailable');
  }
  let message = '';
  try {
    message = String((JSON.parse(detail) as { error?: { message?: string } }).error?.message ?? '');
  } catch {
    // Not JSON: an HTML error page helps nobody.
  }
  return new AssistantUpstreamError(
    `The AI service refused the request (${response.status})${message ? `: ${message.slice(0, 300)}` : '.'}`,
    'request',
  );
}
