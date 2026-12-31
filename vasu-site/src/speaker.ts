import type { DeviceConfig } from './types';

type Sentence = { index: number; text: string; cloud: boolean; audio: Promise<AudioBuffer | null> | null };
/** Sentences fetched ahead of the one playing. Each is a request to a shared host. */
const AHEAD = 2;

/**
 * Speaks one reply at a time, sentence by sentence, with the panel's voice
 * service or the browser's own voice.
 *
 * It keeps track of which sentence has started playing, because that is what an
 * interruption is measured in: the conversation should remember what was heard,
 * not what was generated.
 */
export class Speaker {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private turnId: string | null = null;
  private queue: Sentence[] = [];
  private current: Sentence | null = null;
  private source: AudioBufferSourceNode | null = null;
  private heard = -1;
  private was = false;
  /** Everything said in this reply, for telling its echo from the person. */
  spoken = '';

  constructor(
    private readonly persona: () => DeviceConfig['persona'],
    /** The sentence as audio, or null when it can't be had. */
    private readonly fetchAudio: (text: string) => Promise<ArrayBuffer | null>,
    private readonly changed: () => void,
  ) {}

  /** Must be called from a click: browsers start audio only then. */
  unlock(): void {
    if (!this.context) {
      this.context = new AudioContext();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.connect(this.context.destination);
    }
    void this.context.resume();
  }

  begin(turnId: string): void {
    this.stop();
    this.turnId = turnId;
    this.spoken = '';
  }

  get speaking(): boolean {
    return this.current !== null || this.queue.length > 0;
  }

  say(turnId: string, index: number, text: string, cloud: boolean): void {
    if (this.turnId !== turnId) return;
    this.spoken += ` ${text}`;
    this.queue.push({ index, text, cloud, audio: null });
    this.next();
  }

  /** Falls silent, and returns the last sentence that had begun (-1: none). */
  stop(): number {
    const heard = this.heard;
    const wasBrowserVoice = this.current !== null && this.source === null;
    this.turnId = null;
    this.queue = [];
    this.current = null;
    this.heard = -1;
    this.source?.stop();
    this.source = null;
    if (wasBrowserVoice && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    this.report();
    return heard;
  }

  level(): number {
    if (!this.speaking) return 0;
    // The system voice cannot be measured, so it moves at a talking pace.
    if (!this.source || !this.analyser) return 0.3 + 0.2 * Math.sin(performance.now() / 110);
    const wave = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(wave);
    return Math.min(1, Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length) * 4);
  }

  close(): void {
    this.stop();
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }

  private next(): void {
    for (const sentence of this.queue.slice(0, AHEAD)) sentence.audio ??= sentence.cloud ? this.load(sentence.text) : Promise.resolve(null);
    if (!this.current && this.queue.length > 0) {
      const sentence = this.queue.shift()!;
      this.current = sentence;
      void this.play(sentence);
    }
    this.report();
  }

  private async load(text: string): Promise<AudioBuffer | null> {
    const { context } = this;
    if (!context) return null;
    try {
      const audio = await this.fetchAudio(text);
      return audio && (await context.decodeAudioData(audio));
    } catch {
      return null; // the browser's voice says it instead
    }
  }

  private async play(sentence: Sentence): Promise<void> {
    const buffer = await sentence.audio;
    if (this.current !== sentence) return; // interrupted while it loaded
    const done = () => {
      if (this.current !== sentence) return;
      this.current = null;
      this.source = null;
      this.next();
    };
    if (!buffer || !this.context || !this.analyser) return this.sayWithBrowser(sentence, done);

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    source.onended = done;
    this.source = source;
    this.heard = sentence.index;
    source.start();
  }

  private sayWithBrowser({ index, text }: Sentence, done: () => void): void {
    if (!('speechSynthesis' in window)) return done();
    const persona = this.persona();
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = pickVoice(text, persona?.voiceGender ?? 'NEUTRAL');
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? (/\p{Script=Devanagari}/u.test(text) ? 'hi-IN' : 'en-IN');
    utterance.rate = persona?.speed ?? 1;
    utterance.pitch = persona?.pitch ?? 1;
    utterance.onstart = () => {
      if (this.current?.index === index) this.heard = index;
    };
    utterance.onend = done;
    utterance.onerror = done;
    window.speechSynthesis.speak(utterance);
  }

  /** Reports starting and falling silent. */
  private report(): void {
    if (this.was === this.speaking) return;
    this.was = this.speaking;
    this.changed();
  }
}

const FEMALE = /female|woman|swara|neerja|heera|kalpana|lekha|veena|samantha|zira|aria|jenny|sonia|google (हिन्दी|uk english female|us english)/i;
const MALE = /\bmale|\bman\b|madhur|prabhat|ravi|hemant|rishi|daniel|david|guy|ryan|google uk english male/i;

/** The browser does not say a voice's gender, so its name has to. */
function pickVoice(text: string, gender: string): SpeechSynthesisVoice | null {
  const languages = /\p{Script=Devanagari}/u.test(text) ? ['hi'] : ['en-IN', 'en'];
  const voices = window.speechSynthesis.getVoices();
  const wanted = gender === 'FEMALE' ? FEMALE : gender === 'MALE' ? MALE : null;
  for (const language of languages) {
    const fits = voices.filter((v) => v.lang.replace('_', '-').startsWith(language));
    const match = wanted && fits.find((v) => wanted.test(v.name) && !(wanted === FEMALE && /\bmale\b/i.test(v.name)));
    if (match) return match;
  }
  for (const language of languages) {
    const any = voices.find((v) => v.lang.replace('_', '-').startsWith(language));
    if (any) return any;
  }
  return null;
}
