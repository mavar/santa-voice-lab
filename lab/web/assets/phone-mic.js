class SantaMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.position = 0;
    this.packet = new Int16Array(882);
    this.offset = 0;
  }
  process(inputs) {
    const source = inputs[0]?.[0];
    if (!source) return true;
    const stride = sampleRate / 44100;
    while (this.position < source.length) {
      const value = source[Math.floor(this.position)];
      this.packet[this.offset++] = Math.trunc(Math.max(-1, Math.min(1, value)) * 32767);
      if (this.offset === this.packet.length) {
        this.port.postMessage(this.packet.buffer, [this.packet.buffer]);
        this.packet = new Int16Array(882);
        this.offset = 0;
      }
      this.position += stride;
    }
    this.position -= source.length;
    return true;
  }
}
registerProcessor('santa-mic', SantaMic);
