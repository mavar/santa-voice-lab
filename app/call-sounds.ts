export class CallSounds {
  private context?: AudioContext;
  private ringTimer?: number;
  private ringing?: GainNode;

  dial() {
    try {
      this.context ??= new AudioContext();
      void this.context.resume().catch(() => undefined);
      this.stopDial();
      const ring = () => { this.ringing = this.tone(0, .85); };
      ring();
      this.ringTimer = window.setInterval(ring, 2900);
    } catch { /* The call can still connect if local sound is unavailable. */ }
  }

  stopDial() {
    window.clearInterval(this.ringTimer);
    this.ringTimer = undefined;
    if (this.ringing && this.context) {
      this.ringing.gain.cancelScheduledValues(this.context.currentTime);
      this.ringing.gain.setValueAtTime(0, this.context.currentTime);
    }
    this.ringing = undefined;
  }

  pickup() {
    this.stopDial();
    this.handset(.043);
  }

  hangup() {
    this.stopDial();
    this.handset(.068);
    for (let beep = 0; beep < 4; beep++) this.tone(.19 + beep * .27, .16);
  }

  dispose() {
    this.stopDial();
    void this.context?.close().catch(() => undefined);
    this.context = undefined;
  }

  private handset(level: number) {
    const context = this.context;
    if (!context || context.state === "closed") return;
    const duration = .105;
    const sampleRate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.ceil(duration * sampleRate), sampleRate);
    const samples = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index++) {
      const time = index / sampleRate;
      const attack = Math.min(1, time / .004);
      const body = .72 * Math.sin(2 * Math.PI * 135 * time)
        + .28 * Math.sin(2 * Math.PI * 225 * time);
      const contact = (2 * Math.random() - 1) * Math.exp(-time / .009);
      samples[index] = attack * (body * Math.exp(-time / .023) + .32 * contact);
    }
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    source.buffer = buffer;
    filter.type = "lowpass";
    filter.frequency.value = 620;
    gain.gain.value = level;
    source.connect(filter).connect(gain).connect(context.destination);
    source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
    source.start();
  }

  private tone(delay: number, duration: number) {
    const context = this.context;
    if (!context || context.state === "closed") return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = context.currentTime + delay;
    oscillator.frequency.value = 425;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(.055, start + .018);
    gain.gain.setValueAtTime(.055, start + duration - .02);
    gain.gain.linearRampToValueAtTime(0, start + duration);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(start);
    oscillator.stop(start + duration);
    return gain;
  }
}
