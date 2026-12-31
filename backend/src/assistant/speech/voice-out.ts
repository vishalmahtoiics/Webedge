import { speakable } from '../sentence-chunker';

export interface VoiceSink {
  /** The device says this with its own voice. */
  speak(index: number, text: string): void;
  audioBegin(index: number, text: string): void;
  audio(index: number, chunk: Uint8Array): void;
  audioEnd(index: number): void;
}

export type Synthesize = (text: string, previous: string | undefined) => Promise<AsyncIterable<Uint8Array>>;

/**
 * Speaks a reply sentence by sentence, in order.
 *
 * The next sentence is requested while the current one plays, so there is no
 * gap between them. If the cloud voice fails, the rest of the reply goes to the
 * device's own voice: a change of voice is odd, but silence is worse.
 */
export class VoiceOut {
  readonly pieces: string[] = [];
  private chain: Promise<void> = Promise.resolve();
  private beforeLast: Promise<void> = Promise.resolve();
  private cloudFailed = false;

  constructor(
    private readonly sink: VoiceSink,
    private readonly synthesize: Synthesize | null,
    private readonly signal: AbortSignal,
    private readonly onFailure: (error: unknown) => void,
  ) {}

  push(raw: string): void {
    const text = speakable(raw);
    if (!text) return;
    const index = this.pieces.push(text) - 1;

    if (!this.synthesize || this.cloudFailed) {
      this.chain = this.chain.then(() => {
        if (!this.signal.aborted) this.sink.speak(index, text);
      });
      return;
    }

    const previousDone = this.chain;
    // Requested when the sentence before last has finished, so two at most are
    // in flight; voice plans allow only a few at once.
    const audio = this.beforeLast.then(() =>
      this.signal.aborted || this.cloudFailed ? null : this.synthesize!(text, this.pieces[index - 1]),
    );
    audio.catch(() => undefined); // handled below, in order
    this.beforeLast = previousDone;

    this.chain = previousDone.then(async () => {
      let began = false;
      try {
        const stream = await audio;
        if (this.signal.aborted) return;
        if (!stream) return this.sink.speak(index, text);
        for await (const chunk of stream) {
          if (this.signal.aborted) return;
          if (!began) this.sink.audioBegin(index, text);
          began = true;
          this.sink.audio(index, chunk);
        }
        this.sink.audioEnd(index);
      } catch (error) {
        if (this.signal.aborted) return;
        if (!this.cloudFailed) this.onFailure(error);
        this.cloudFailed = true;
        // Half a sentence was heard: move on rather than say it twice.
        if (began) this.sink.audioEnd(index);
        else this.sink.speak(index, text);
      }
    });
  }

  finished(): Promise<void> {
    return this.chain;
  }
}

/** What had been said when playback reached piece `heard` (-1: nothing). */
export function heardText(pieces: string[], heard: number): string {
  return pieces.slice(0, Math.max(0, heard + 1)).join(' ');
}
