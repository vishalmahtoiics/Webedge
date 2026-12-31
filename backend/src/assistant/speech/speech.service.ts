import { Inject, Injectable } from '@nestjs/common';
import { ASSISTANT_ENDPOINTS, type AssistantEndpoints } from '../endpoints';
import { AssistantUpstreamError } from '../llm/types';

export const TTS_SAMPLE_RATE = 24_000;

export type Voice = { id: string; name: string; description: string; previewUrl: string | null };

export type SpeakInput = {
  apiKey: string;
  model: string;
  voiceId: string;
  text: string;
  previousText?: string;
  stability: number;
  style: number;
  speed: number;
  signal: AbortSignal;
};

/** The cloud voice, over HTTP. Audio is 16-bit mono PCM at 24 kHz. */
@Injectable()
export class SpeechService {
  constructor(@Inject(ASSISTANT_ENDPOINTS) private readonly endpoints: AssistantEndpoints) {}

  /** Resolves once audio has started, so a failure can still fall back. */
  async speak(input: SpeakInput): Promise<AsyncIterable<Uint8Array>> {
    const url = `${this.endpoints.speechHttp}/v1/text-to-speech/${encodeURIComponent(input.voiceId)}/stream?output_format=pcm_${TTS_SAMPLE_RATE}`;
    const response = await this.call(url, input.apiKey, {
      method: 'POST',
      body: JSON.stringify({
        text: input.text,
        model_id: input.model,
        ...(input.previousText ? { previous_text: input.previousText } : {}),
        voice_settings: {
          stability: input.stability,
          similarity_boost: 0.75,
          style: input.style,
          // The service accepts a narrower range than the on-device voice.
          speed: Math.min(1.2, Math.max(0.7, input.speed)),
        },
      }),
      signal: input.signal,
    });
    if (!response.body) throw new AssistantUpstreamError('The voice service returned no audio.', 'unavailable');
    return response.body as unknown as AsyncIterable<Uint8Array>;
  }

  /** Called when someone opens the voice picker, never on a page load. */
  async voices(apiKey: string): Promise<Voice[]> {
    const response = await this.call(`${this.endpoints.speechHttp}/v2/voices?page_size=100`, apiKey, {
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json()) as {
      voices?: Array<{ voice_id?: string; name?: string; description?: string | null; labels?: Record<string, string>; preview_url?: string | null }>;
    };
    return (body.voices ?? [])
      .filter((v) => v.voice_id && v.name)
      .map((v) => ({
        id: v.voice_id!,
        name: v.name!,
        description: v.description || Object.values(v.labels ?? {}).join(', '),
        previewUrl: v.preview_url ?? null,
      }));
  }

  private async call(url: string, apiKey: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers: { 'Content-Type': 'application/json', 'xi-api-key': apiKey },
        redirect: 'error',
      });
    } catch (error) {
      if (init.signal?.aborted && init.method === 'POST') throw error;
      throw new AssistantUpstreamError("The voice service couldn't be reached.", 'unavailable');
    }
    if (response.ok) return response;

    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401) throw new AssistantUpstreamError('The voice key was not accepted, or its credit has run out.', 'credential');
    if (response.status === 429) throw new AssistantUpstreamError('The voice service is limiting requests.', 'rate');
    throw new AssistantUpstreamError(`The voice service refused the request (${response.status}).`, 'request');
  }
}
