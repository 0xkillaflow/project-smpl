// Мультяшные звуки, синтезированные WebAudio: никаких файлов, мгновенный отклик.
// Громкость небольшая, а микрофон открыт с эхоподавлением, поэтому выстрелы и
// взрывы не воспринимаются распознавателем как речь.

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  muted = false;

  /** Создавать по клику пользователя: браузер не даёт запускать звук без жеста. */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.32;
      this.master.connect(this.ctx.destination);
    }
    void this.ctx.resume();
  }

  close() { void this.ctx?.close(); this.ctx = null; }

  private tone(freq: number, to: number, dur: number, type: OscillatorType, vol = 0.5, delay = 0) {
    if (this.muted || !this.ctx || !this.master) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noise(dur: number, vol: number, cutoff: number) {
    if (this.muted || !this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(cutoff, t);
    f.frequency.exponentialRampToValueAtTime(80, t + dur);
    const g = this.ctx.createGain();
    g.gain.value = vol;
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
  }

  shoot() { this.tone(520, 1400, 0.12, 'square', 0.18); }
  boom() { this.noise(0.45, 0.9, 1800); this.tone(140, 50, 0.3, 'sine', 0.6); }
  miss() { this.tone(330, 110, 0.45, 'sawtooth', 0.22); this.noise(0.2, 0.3, 600); }
  nope() { this.tone(260, 200, 0.12, 'triangle', 0.18); }
  levelUp() { [523, 659, 784, 1046].forEach((f, i) => this.tone(f, f, 0.14, 'triangle', 0.3, i * 0.08)); }
  gameOver() { [392, 330, 262, 196].forEach((f, i) => this.tone(f, f * 0.98, 0.25, 'triangle', 0.3, i * 0.16)); }
}
