/** Hearing the person, by the panel's cloud service or by the browser itself. */
export interface Listener {
  /** Resolves once the microphone is open. Rejects with words to show. */
  start(): Promise<void>;
  stop(): void;
  /** How loud it is now, 0 to 1. */
  level(): number;
}

const MIC_REFUSED = 'The microphone is blocked. Allow it for this site in your browser, then try again.';
const NO_MIC = 'No microphone was found.';

const micProblem = (error: unknown) =>
  new Error(error instanceof DOMException && error.name === 'NotFoundError' ? NO_MIC : MIC_REFUSED);

/** Sends microphone audio up the live connection, for the server to transcribe. */
export class StreamListener implements Listener {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private stopped = false;
  private loudness = 0;

  constructor(private readonly send: (audio: ArrayBuffer) => void) {}

  async start(): Promise<void> {
    // Browsers only hand out the microphone over HTTPS.
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Voice needs a secure (https) address.');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      throw micProblem(error);
    }
    // They may have pressed stop while the browser was asking.
    if (this.stopped) return this.release();

    const context = new AudioContext();
    this.context = context;
    await context.audioWorklet.addModule('/vasu/mic-worklet.js');
    if (this.stopped) return this.release();

    const worklet = new AudioWorkletNode(context, 'vasu-mic', { numberOfOutputs: 0 });
    worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (this.stopped) return;
      let sum = 0;
      const samples = new Int16Array(data);
      for (const s of samples) sum += s * s;
      this.loudness = Math.min(1, Math.sqrt(sum / samples.length) / 6000);
      this.send(data);
    };
    context.createMediaStreamSource(this.stream).connect(worklet);
    await context.resume();
  }

  stop(): void {
    this.stopped = true;
    this.release();
  }

  level(): number {
    return this.loudness;
  }

  private release(): void {
    // Stopping the tracks is what turns off the browser's recording indicator.
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }
}

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};
type RecognitionClass = new () => Recognition;

const recognitionClass = (): RecognitionClass | undefined => {
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

const PROBLEMS: Record<string, string> = {
  'not-allowed': MIC_REFUSED,
  'service-not-allowed': MIC_REFUSED,
  'audio-capture': NO_MIC,
  network: "The browser's speech service couldn't be reached.",
  'language-not-supported': "This browser can't listen in the language set in the panel.",
};

/** The browser's own recognizer. Chrome, Edge and Safari have one. */
export class BrowserListener implements Listener {
  private recognition: Recognition | null = null;
  private stopped = false;
  private heardAt = 0;

  constructor(
    private readonly language: string | null,
    private readonly events: { partial(text: string): void; final(text: string): void; failed(problem: string): void },
  ) {}

  start(): Promise<void> {
    const Recognizer = recognitionClass();
    if (!Recognizer) {
      return Promise.reject(
        new Error("This browser can't recognize speech. Use Chrome, Edge or Safari, or turn on cloud listening in the panel."),
      );
    }
    return new Promise((resolve, reject) => {
      const recognition = new Recognizer();
      this.recognition = recognition;
      let started = false;
      let problem: string | null = null;

      recognition.lang = this.language ?? navigator.language;
      // On Android, continuous results repeat everything said so far.
      recognition.continuous = !/Android/i.test(navigator.userAgent);
      recognition.interimResults = true;
      recognition.onstart = () => {
        started = true;
        resolve();
      };
      recognition.onresult = ({ resultIndex, results }) => {
        if (this.stopped) return;
        this.heardAt = performance.now();
        let partial = '';
        for (let i = resultIndex; i < results.length; i++) {
          const result = results[i]!;
          const text = result[0]!.transcript.trim();
          if (!result.isFinal) partial += ` ${text}`;
          else if (text) this.events.final(text);
        }
        if (partial.trim()) this.events.partial(partial.trim());
      };
      recognition.onerror = ({ error }) => (problem = PROBLEMS[error] ?? problem);
      // It ends by itself after a silence. A conversation has silences.
      recognition.onend = () => {
        if (this.stopped) return resolve();
        if (problem) {
          this.stopped = true;
          return started ? this.events.failed(problem) : reject(new Error(problem));
        }
        setTimeout(() => {
          if (!this.stopped) recognition.start();
        }, 250);
      };
      recognition.start();
    });
  }

  stop(): void {
    this.stopped = true;
    this.recognition?.abort();
  }

  /** The recognizer does not say how loud it is, only that words arrived. */
  level(): number {
    return Math.max(0, 0.5 - (performance.now() - this.heardAt) / 1200);
  }
}
