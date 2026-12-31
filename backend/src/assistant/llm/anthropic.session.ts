import Anthropic from '@anthropic-ai/sdk';
import {
  AssistantUpstreamError,
  type LlmSession,
  type SessionInput,
  type Step,
  type ToolOutcome,
} from './types';

/** Models that take `fallbacks`: a declined request is answered by another model. */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/;
/** Models from before the effort parameter existed for their tier. */
const NO_EFFORT = /^claude-(haiku-4-5|sonnet-4-5)/;

export class AnthropicSession implements LlmSession {
  private readonly client: Anthropic;
  private readonly messages: Anthropic.Beta.BetaMessageParam[];

  constructor(private readonly input: SessionInput) {
    this.client = new Anthropic({
      apiKey: input.apiKey,
      ...(input.baseUrl ? { baseURL: input.baseUrl } : {}),
      timeout: 120_000,
      maxRetries: 1, // someone is standing there waiting
    });
    // Earlier turns go back as plain text, with no thinking blocks. Those are
    // valid only in the exact conversation that produced them, and a stored
    // transcript that was interrupted, trimmed or deleted from is not that.
    this.messages = input.history.map((turn) => ({ role: turn.role, content: turn.content }));
  }

  async next(onText: (delta: string) => void, outcomes?: ToolOutcome[]): Promise<Step> {
    if (outcomes) {
      this.messages.push({
        role: 'user',
        content: outcomes.map((o) => ({
          type: 'tool_result' as const,
          tool_use_id: o.id,
          content: o.content,
          is_error: o.isError,
        })),
      });
    }

    const { model, effort } = this.input;
    try {
      const stream = this.client.beta.messages.stream(
        {
          model,
          max_tokens: this.input.maxOutputTokens,
          system: this.input.system,
          messages: this.messages,
          cache_control: { type: 'ephemeral' },
          ...(this.input.tools.length > 0
            ? {
                tools: this.input.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  input_schema: tool.schema as Anthropic.Beta.BetaTool.InputSchema,
                  eager_input_streaming: true,
                })),
              }
            : {}),
          ...(effort && !NO_EFFORT.test(model)
            ? { output_config: { effort: effort as 'low' | 'medium' | 'high' } }
            : {}),
          ...(FALLBACK_MODELS.test(model)
            ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
            : {}),
        },
        { signal: this.input.signal },
      );
      stream.on('text', (delta) => onText(delta));
      const message = await stream.finalMessage();
      // Unchanged, thinking blocks included: within one reply they are required.
      this.messages.push({ role: 'assistant', content: message.content });

      const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      const toolCalls = message.content.flatMap((b) =>
        b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : [],
      );
      const stop: Step['stop'] =
        message.stop_reason === 'tool_use' ? 'tools'
        : message.stop_reason === 'refusal' ? 'refused'
        : message.stop_reason === 'max_tokens' ? 'length'
        : 'end';

      return {
        text,
        // A call cut off by any other stop can parse as a valid, shorter one.
        toolCalls: stop === 'tools' ? toolCalls : [],
        stop,
        model: message.model,
        usage: {
          inputTokens: message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0),
          cachedTokens: message.usage.cache_read_input_tokens ?? 0,
          outputTokens: message.usage.output_tokens,
        },
      };
    } catch (error) {
      if (this.input.signal.aborted) throw error;
      throw describe(error);
    }
  }
}

function describe(error: unknown): Error {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new AssistantUpstreamError('The AI key was not accepted. Replace it in the panel under AI Assistant.', 'credential');
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new AssistantUpstreamError('The AI model set in the panel was not found.', 'request');
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AssistantUpstreamError('The AI service is limiting requests. Try again in a moment.', 'rate');
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new AssistantUpstreamError(`The AI service refused the request: ${error.message.slice(0, 300)}`, 'request');
  }
  return new AssistantUpstreamError("The AI service couldn't be reached. Try again in a moment.", 'unavailable');
}
