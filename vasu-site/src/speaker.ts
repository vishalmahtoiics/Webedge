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
    const utterance = utteranceOf(text, this.persona());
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

export type Script = 'hi' | 'en';
const LANGUAGES = { hi: ['hi'], en: ['en-IN', 'en'] };
const SAMPLE = { hi: 'नमस्ते, मैं वासु हूँ। बताओ, आज क्या करना है?', en: 'Hi, I am Vasu. What shall we do today?' };
const chosenKey = (script: Script) => `vasu.voice.${script}`;
const scriptOf = (text: string): Script => (/\p{Script=Devanagari}/u.test(text) ? 'hi' : 'en');

const FEMALE = /female|woman|swara|neerja|heera|kalpana|lekha|veena|samantha|zira|aria|jenny|sonia|google (हिन्दी|uk english female|us english)/i;
const MALE = /\bmale|\bman\b|madhur|prabhat|ravi|hemant|rishi|daniel|david|guy|ryan|google uk english male/i;
/** Edge's online voices sound like a person. Most installed ones do not. */
const NATURAL = [/natural|online|neural|premium|enhanced/i, /google/i];

const isMale = (v: SpeechSynthesisVoice) => MALE.test(v.name) && !/female|woman/i.test(v.name);
/** The browser does not say a voice's gender, so its name has to. */
const fits = (v: SpeechSynthesisVoice, gender: string) =>
  gender === 'MALE' ? isMale(v) : gender === 'FEMALE' ? FEMALE.test(v.name) && !isMale(v) : true;
const quality = (v: SpeechSynthesisVoice) => {
  const rank = NATURAL.findIndex((name) => name.test(v.name));
  return rank < 0 ? NATURAL.length : rank;
};

/** This browser's voices for a script, the best choice first. */
export function voicesFor(script: Script, gender: string): Array<{ voice: SpeechSynthesisVoice; fits: boolean }> {
  if (!('speechSynthesis' in window)) return [];
  const language = (v: SpeechSynthesisVoice) => LANGUAGES[script].findIndex((l) => v.lang.replace('_', '-').startsWith(l));
  return window.speechSynthesis
    .getVoices()
    .filter((v) => language(v) >= 0)
    .map((voice) => ({ voice, fits: fits(voice, gender) }))
    .sort((a, b) => Number(b.fits) - Number(a.fits) || language(a.voice) - language(b.voice) || quality(a.voice) - quality(b.voice));
}

/** The one they picked in Settings, if this browser still has it, or the best. */
export function voiceFor(script: Script, gender: string): SpeechSynthesisVoice | null {
  const voices = voicesFor(script, gender);
  const chosen = localStorage.getItem(chosenKey(script));
  return (voices.find((v) => v.voice.voiceURI === chosen) ?? voices[0])?.voice ?? null;
}

export function chooseVoice(script: Script, voiceURI: string): void {
  localStorage.setItem(chosenKey(script), voiceURI);
}

export function playSample(script: Script, persona: DeviceConfig['persona']): void {
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utteranceOf(SAMPLE[script], persona));
}

function utteranceOf(text: string, persona: DeviceConfig['persona']): SpeechSynthesisUtterance {
  const script = scriptOf(text);
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = voiceFor(script, persona?.voiceGender ?? 'NEUTRAL');
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang ?? (script === 'hi' ? 'hi-IN' : 'en-IN');
  utterance.rate = persona?.speed ?? 1;
  utterance.pitch = persona?.pitch ?? 1;
  return utterance;
}
