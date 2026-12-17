// Turns the mixed audio into 16-bit PCM and hands it to the page in ~100 ms blocks,
// the format Deepgram and AssemblyAI streaming expect. Runs at the context's rate (16 kHz).
class PcmWriter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 10);
    this.block = new Int16Array(this.size);
    this.pos = 0;
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const v = Math.max(-1, Math.min(1, ch[i]));
      this.block[this.pos++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (this.pos === this.size) {
        this.port.postMessage(this.block.buffer, [this.block.buffer]);
        this.block = new Int16Array(this.size); // the old buffer was handed over and is now empty
        this.pos = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-writer', PcmWriter);
