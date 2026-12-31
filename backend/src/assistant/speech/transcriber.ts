import WebSocket from 'ws';

export type TranscriptSegment = { speaker: string | null; text: string };

export type TranscriberEvents = {
  partial(text: string): void;
  /** One finished stretch of speech, split by speaker when diarizing. */
  final(segments: TranscriptSegment[]): void;
  /** Two speakers turned out to be the same person. */
  merged(from: string, to: string): void;
  /** Called at most once. After it, nothing else is called. */
  closed(problem: string | null): void;
};

export type TranscriberOptions = {
  url: string;
  apiKey: string;
  model: string;
  language: string | null;
  diarize: boolean;
};

const SAMPLE_RATE = 16_000;
/** Audio held while the connection opens: five seconds, and no more. */
const MAX_PENDING_BYTES = SAMPLE_RATE * 2 * 5;

type Wire = {
  message_type?: string;
  text?: string;
  error?: string;
  words?: Array<{ text?: string; type?: string; speaker_id?: string | null }>;
  from_speaker_id?: string;
  to_speaker_id?: string;
};

const ERRORS: Record<string, string> = {
  auth_error: 'The voice key was not accepted.',
  quota_exceeded: 'The voice service credit has run out.',
  rate_limited: 'The voice service is limiting requests.',
  session_time_limit_exceeded: 'The listening session reached its time limit.',
};

/**
 * One live transcription session: microphone audio in, words out.
 *
 * The audio is relayed and never written anywhere. What WebEdge keeps is the
 * text, which is what the person is shown and can delete.
 */
export class Transcriber {
  private readonly socket: WebSocket;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private ready = false;
  private done = false;
  private bytes = 0;

  constructor(
    private readonly options: TranscriberOptions,
    private readonly events: TranscriberEvents,
  ) {
    const live = options.model.startsWith('scribe_v3');
    const query = new URLSearchParams({
      model_id: options.model,
      audio_format: `pcm_${SAMPLE_RATE}`,
      // Turn prediction hears that a sentence is unfinished; plain silence
      // detection cuts people off when they stop to think. Only v3 has it.
      commit_strategy: live && !options.diarize ? 'turn_prediction' : 'vad',
      vad_silence_threshold_secs: options.diarize ? '1.0' : live ? '1.5' : '0.9',
    });
    // The service takes a language, not a locale: "en-IN" is "en".
    if (options.language) query.set('language_code', options.language.split('-')[0]!);
    if (options.diarize && live) query.set('diarize', 'true');

    this.socket = new WebSocket(`${options.url}/v1/speech-to-text/realtime?${query}`, {
      headers: { 'xi-api-key': options.apiKey },
      handshakeTimeout: 10_000,
    });
    this.socket.on('message', (data) => this.receive(String(data)));
    this.socket.on('error', () => this.finish("The voice service couldn't be reached."));
    this.socket.on('close', () => this.finish(this.ready ? null : "The voice service couldn't be reached."));
  }

  get seconds(): number {
    return this.bytes / (SAMPLE_RATE * 2);
  }

  /** 16-bit mono PCM at 16 kHz. */
  audio(chunk: Buffer): void {
    if (this.done) return;
    if (!this.ready) {
      this.pending.push(chunk);
      this.pendingBytes += chunk.length;
      while (this.pendingBytes > MAX_PENDING_BYTES) this.pendingBytes -= this.pending.shift()!.length;
      return;
    }
    this.send(chunk);
  }

  close(): void {
    this.finish(null);
  }

  private send(chunk: Buffer): void {
    this.bytes += chunk.length;
    this.socket.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: chunk.toString('base64'),
        commit: false,
        sample_rate: SAMPLE_RATE,
      }),
    );
  }

  private receive(raw: string): void {
    if (this.done) return;
    let message: Wire;
    try {
      message = JSON.parse(raw) as Wire;
    } catch {
      return;
    }
    const diarizing = this.options.diarize && this.options.model.startsWith('scribe_v3');

    switch (message.message_type) {
      case 'session_started':
        this.ready = true;
        for (const chunk of this.pending) this.send(chunk);
        this.pending = [];
        break;
      case 'partial_transcript':
        if (message.text?.trim()) this.events.partial(message.text.trim());
        break;
      case 'committed_transcript':
        // When diarizing, the same words follow with speakers attached.
        if (!diarizing && message.text?.trim()) this.events.final([{ speaker: null, text: message.text.trim() }]);
        break;
      case 'diarized_transcript': {
        const segments = bySpeaker(message);
        if (segments.length > 0) this.events.final(segments);
        break;
      }
      case 'speakers_merged':
        if (message.from_speaker_id && message.to_speaker_id) {
          this.events.merged(message.from_speaker_id, message.to_speaker_id);
        }
        break;
      default:
        // Errors are the messages that carry `error`. A too-quiet stretch is
        // reported as one and is not a failure.
        if (message.error && message.message_type !== 'insufficient_audio_activity') {
          this.finish(ERRORS[message.message_type ?? ''] ?? 'The voice service stopped listening.');
        }
    }
  }

  private finish(problem: string | null): void {
    if (this.done) return;
    this.done = true;
    this.pending = [];
    // terminate() on a socket still connecting emits 'error', already ignored.
    this.socket.terminate();
    this.events.closed(problem);
  }
}

export function bySpeaker(message: Pick<Wire, 'text' | 'words'>): TranscriptSegment[] {
  const words = message.words ?? [];
  if (words.length === 0) {
    const text = message.text?.trim();
    return text ? [{ speaker: null, text }] : [];
  }
  // Spacing arrives either as entries of its own or not at all.
  const spaced = words.some((w) => w.type === 'spacing');
  const out: TranscriptSegment[] = [];
  for (const word of words) {
    const speaker = word.speaker_id ?? null;
    const last = out[out.length - 1];
    if (last && (word.type === 'spacing' || last.speaker === speaker)) {
      last.text += (spaced ? '' : ' ') + (word.text ?? '');
    } else {
      out.push({ speaker, text: word.text ?? '' });
    }
  }
  return out.map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() })).filter((s) => s.text);
}
