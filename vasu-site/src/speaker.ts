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

  /** A short rising note: it heard its name. Silent until the page has been clicked. */
  chime(): void {
    const { context } = this;
    if (context?.state !== 'running') return;
    const tone = context.createOscillator();
    const volume = context.createGain();
    const now = context.currentTime;
    tone.frequency.setValueAtTime(620, now);
    tone.frequency.exponentialRampToValueAtTime(930, now + 0.12);
    volume.gain.setValueAtTime(0.0001, now);
    volume.gain.exponentialRampToValueAtTime(0.12, now + 0.03);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    tone.connect(volume).connect(context.destination);
    tone.start(now);
    tone.stop(now + 0.24);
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

/** Edge's online voices sound like a person. Most installed ones do not. */
const NATURAL = [/natural|online|neural|premium|enhanced/i, /google/i];

/** The best-sounding voice of the right gender. The browser does not say a voice's gender, so its name has to. */
function pickVoice(text: string, gender: string): SpeechSynthesisVoice | null {
  const isMale = (v: SpeechSynthesisVoice) => MALE.test(v.name) && !/female|woman/i.test(v.name);
  const fits = (v: SpeechSynthesisVoice) => (gender === 'MALE' ? isMale(v) : gender === 'FEMALE' ? FEMALE.test(v.name) && !isMale(v) : true);
  const quality = (v: SpeechSynthesisVoice) => {
    const rank = NATURAL.findIndex((name) => name.test(v.name));
    return rank < 0 ? NATURAL.length : rank;
  };
  const voices = window.speechSynthesis.getVoices();
  const languages = /\p{Script=Devanagari}/u.test(text) ? ['hi'] : ['en-IN', 'en'];
  for (const wanted of [fits, () => true]) {
    for (const language of languages) {
      const found = voices.filter((v) => v.lang.replace('_', '-').startsWith(language) && wanted(v)).sort((a, b) => quality(a) - quality(b));
      if (found[0]) return found[0];
    }
  }
  return null;
}
