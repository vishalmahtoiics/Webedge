export const MIC_REFUSED = 'The microphone is blocked. Allow it for this site in your browser, then try again.';
export const NO_MIC = 'No microphone was found.';

/** Someone in India with an English browser speaks Indian English, with Hindi in it. */
const spokenLanguage = () =>
  /^en/i.test(navigator.language) && /Kolkata|Calcutta/.test(Intl.DateTimeFormat().resolvedOptions().timeZone) ? 'en-IN' : navigator.language;

/**
 * Whether it may keep listening for its name. Not on phones and tablets: their
 * recognizers stop at every silence, and Android's beeps each time it starts.
 * The Android app is for those.
 */
export const canWait = (): boolean =>
  recognitionClass() !== undefined &&
  !/Android|iPhone|iPad/i.test(navigator.userAgent) &&
  !(/Mac OS/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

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

/** Hears the person with the browser's own recognizer. Chrome, Edge and Safari have one. */
export class Listener {
  private recognition: Recognition | null = null;
  private stopped = false;
  private heardAt = 0;

  constructor(
    private readonly language: string | null,
    private readonly events: { partial(text: string): void; final(text: string): void; failed(problem: string): void },
  ) {}

  /** Resolves once the microphone is open. Rejects with words to show. */
  start(): Promise<void> {
    const Recognizer = recognitionClass();
    if (!Recognizer) {
      return Promise.reject(
        new Error("This browser can't recognize speech. Use Chrome, Edge or Safari."),
      );
    }
    return new Promise((resolve, reject) => {
      const recognition = new Recognizer();
      this.recognition = recognition;
      let started = false;
      let problem: string | null = null;

      recognition.lang = this.language ?? spokenLanguage();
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
