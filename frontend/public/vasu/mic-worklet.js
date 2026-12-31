/**
 * Turns the microphone into what the assistant listens to: 16-bit mono PCM at
 * 16 kHz, a tenth of a second at a time. Each output sample is the average of
 * the input it covers, which keeps higher frequencies from folding back in.
 */
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.sum = 0;
    this.count = 0;
    this.position = 0;
    this.out = new Int16Array(1600);
    this.filled = 0;
  }

  process(inputs) {
    const input = inputs[0][0];
    if (!input) return true;
    for (const sample of input) {
      this.sum += sample;
      this.count += 1;
      this.position += 1;
      if (this.position < this.ratio) continue;
      this.position -= this.ratio;
      const value = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = 0;
      this.count = 0;
      this.out[this.filled++] = value * 32767;
      if (this.filled === this.out.length) {
        const chunk = this.out;
        this.out = new Int16Array(1600);
        this.filled = 0;
        this.port.postMessage(chunk.buffer, [chunk.buffer]);
      }
    }
    return true;
  }
}

registerProcessor('vasu-mic', MicProcessor);
