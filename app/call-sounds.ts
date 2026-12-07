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

  hangup() {
    this.stopDial();
    for (let beep = 0; beep < 4; beep++) this.tone(beep * .27, .16);
  }

  dispose() {
    this.stopDial();
    void this.context?.close().catch(() => undefined);
    this.context = undefined;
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
