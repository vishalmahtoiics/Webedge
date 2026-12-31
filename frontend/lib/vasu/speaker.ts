import type { DeviceConfig } from './types';

const SAMPLE_RATE = 24_000;

/**
 * Speaks one reply at a time, from streamed audio or with the browser's voice.
 *
 * It keeps track of which sentence has started playing, because that is what an
 * interruption is measured in: the conversation should remember what was heard,
 * not what was generated.
 */
export class Speaker {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private turn: { id: string; head: string } | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private playUntil = 0;
  private starts: Array<{ index: number; at: number }> = [];
  private odd: Uint8Array = new Uint8Array(0);
  private queue: Array<{ index: number; text: string }> = [];
  private utterance: SpeechSynthesisUtterance | null = null;
  private lastUtterance = -1;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private was = false;
  /** Everything said in this reply, for telling its echo from the person. */
  spoken = '';

  constructor(
    private readonly persona: () => DeviceConfig['persona'],
    private readonly changed: () => void,
  ) {}

  /** Must be called from a click: browsers start audio only then. */
  unlock(): void {
    if (!this.context) {
      // At the audio's own rate, so chunks join without a click between them.
      this.context = new AudioContext({ sampleRate: SAMPLE_RATE });
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.connect(this.context.destination);
    }
    void this.context.resume();
  }

  begin(turnId: string): void {
    this.stop();
    this.turn = { id: turnId, head: turnId.replace(/-/g, '').slice(0, 8) };
    this.spoken = '';
  }

  get speaking(): boolean {
    return this.playing || this.utterance !== null || this.queue.length > 0;
  }

  private get playing(): boolean {
    return this.context !== null && this.playUntil > this.context.currentTime;
  }

  audioBegin(turnId: string, index: number, text: string): void {
    if (this.turn?.id !== turnId || !this.context) return;
    this.odd = new Uint8Array(0);
    this.spoken += ` ${text}`;
    this.starts.push({ index, at: Math.max(this.playUntil, this.context.currentTime) });
  }

  /** [turn: 4 bytes][sentence: 2 bytes][PCM16] */
  audio(frame: ArrayBuffer): void {
    const { context, analyser } = this;
    if (!context || !analyser || !this.turn || frame.byteLength <= 6) return;
    const head = [...new Uint8Array(frame, 0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (head !== this.turn.head) return; // from a reply that was interrupted

    // A chunk can end halfway through a sample.
    const bytes = new Uint8Array(this.odd.length + frame.byteLength - 6);
    bytes.set(this.odd);
    bytes.set(new Uint8Array(frame, 6), this.odd.length);
    const length = bytes.length >> 1;
    this.odd = bytes.slice(length * 2);
    if (length === 0) return;

    const buffer = context.createBuffer(1, length, SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);
    source.onended = () => this.sources.delete(source);
    this.sources.add(source);
    const at = Math.max(this.playUntil, context.currentTime + 0.05);
    source.start(at);
    this.playUntil = at + buffer.duration;
    this.watch();
  }

  /** The browser's own voice says this one. */
  say(turnId: string, index: number, text: string): void {
    if (this.turn?.id !== turnId || !('speechSynthesis' in window)) return;
    this.spoken += ` ${text}`;
    this.queue.push({ index, text });
    this.watch();
  }

  /** Falls silent, and returns the last sentence that had begun (-1: none). */
  stop(): number {
    const now = this.context?.currentTime ?? 0;
    const heard = Math.max(this.lastUtterance, ...this.starts.filter((s) => s.at <= now).map((s) => s.index), -1);

    this.turn = null;
    this.queue = [];
    this.starts = [];
    this.lastUtterance = -1;
    this.playUntil = 0;
    for (const source of this.sources) source.stop();
    this.sources.clear();
    if (this.utterance) {
      this.utterance = null;
      window.speechSynthesis.cancel();
    }
    this.watch();
    return heard;
  }

  level(): number {
    if (!this.speaking) return 0;
    // The system voice cannot be measured, so it moves at a talking pace.
    if (!this.playing || !this.analyser) return 0.3 + 0.2 * Math.sin(performance.now() / 110);
    const wave = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(wave);
    return Math.min(1, Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length) * 4);
  }

  close(): void {
    this.stop();
    if (this.timer) clearTimeout(this.timer);
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }

  /** Reports starting and falling silent, and starts the browser voice in its turn. */
  private watch(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.playing) {
      this.timer = setTimeout(() => this.watch(), Math.max(20, (this.playUntil - this.context!.currentTime) * 1000 + 20));
    } else if (!this.utterance && this.queue.length > 0) {
      this.sayNext();
    }
    if (this.was !== this.speaking) {
      this.was = this.speaking;
      this.changed();
    }
  }

  private sayNext(): void {
    const { index, text } = this.queue.shift()!;
    const persona = this.persona();
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = pickVoice(text, persona?.voiceGender ?? 'NEUTRAL');
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? (/\p{Script=Devanagari}/u.test(text) ? 'hi-IN' : 'en-IN');
    utterance.rate = persona?.speed ?? 1;
    utterance.pitch = persona?.pitch ?? 1;
    utterance.onstart = () => {
      if (this.utterance === utterance) this.lastUtterance = index;
    };
    const next = () => {
      if (this.utterance !== utterance) return;
      this.utterance = null;
      this.watch();
    };
    utterance.onend = next;
    utterance.onerror = next;
    this.utterance = utterance;
    window.speechSynthesis.speak(utterance);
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
