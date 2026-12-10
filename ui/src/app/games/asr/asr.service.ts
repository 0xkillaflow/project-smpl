import { Injectable, computed, signal } from '@angular/core';
import { AsrModel } from '../../core/models';

/** Распознанная фраза. */
export interface AsrResult {
  text: string;
  /** Сколько считала модель, мс. */
  ms: number;
  /** Когда игрок начал говорить (performance.now()), чтобы мерить реакцию честно. */
  speechStart: number;
}

export type AsrState = 'idle' | 'loading' | 'ready' | 'error';
export type MicState = 'off' | 'asking' | 'on' | 'denied' | 'error';

// Детектор голоса (VAD) по энергии сигнала, кадрами по 20 мс. Отдельная модель
// VAD (Silero) была бы устойчивее к шуму, но это ещё одна ONNX-модель и файлы;
// для коротких отдельных слов энергетического порога с адаптивным уровнем шума хватает.
const FRAME_MS = 20;
const PRE_ROLL = 15;        // кадров (300 мс) звука ДО срабатывания — чтобы не съесть начало слова
const START_FRAMES = 2;     // подряд громких кадров, чтобы считать, что начали говорить
const END_SILENCE = 18;     // ~360 мс тишины — фраза закончилась
const MAX_FRAMES = 200;     // 4 с — дольше одно слово не произносят, режем
const MIN_VOICED = 5;       // <100 мс голоса — это щелчок/стук, а не слово
const TARGET_RATE = 16000;  // Whisper ждёт 16 кГц моно

// AudioWorklet копит сэмплы в кадры по 20 мс и отдаёт их в основной поток.
// Код подключаем через Blob URL, чтобы не настраивать отдельный ассет в сборке.
const WORKLET = `
class InklingCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(Math.round(sampleRate * ${FRAME_MS / 1000})); this.i = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let k = 0; k < ch.length; k++) {
      this.buf[this.i++] = ch[k];
      if (this.i === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.i = 0; }
    }
    return true;
  }
}
registerProcessor('inkling-capture', InklingCapture);
`;

/**
 * Распознавание речи для игр: микрофон → детектор голоса → Whisper в Web Worker.
 * Синглтон: модель загружается один раз и живёт между партиями и переходами
 * по страницам; микрофон же выключается, когда игра закрыта (stopMic), чтобы
 * у пользователя не горел индикатор записи.
 */
@Injectable({ providedIn: 'root' })
export class AsrService {
  readonly state = signal<AsrState>('idle');
  readonly model = signal<AsrModel | null>(null);
  readonly device = signal<string>('');
  readonly progress = signal<{ loaded: number; total: number }>({ loaded: 0, total: 0 });
  readonly error = signal<string>('');

  readonly mic = signal<MicState>('off');
  /** Уровень сигнала 0..1 для индикатора. */
  readonly level = signal(0);
  /** Игрок сейчас говорит (сработал детектор голоса). */
  readonly speaking = signal(false);
  /** Сколько фраз ждут распознавания. */
  readonly pending = signal(0);
  readonly busy = computed(() => this.speaking() || this.pending() > 0);

  /** Подписчик на распознанные фразы (игра или проверка микрофона). */
  onResult: ((r: AsrResult) => void) | null = null;
  /** Когда false — звук не распознаём (пауза), но индикатор уровня работает. */
  listening = true;

  private worker: Worker | null = null;
  private seq = 0;
  private queue: { id: number; audio: Float32Array; speechStart: number }[] = [];
  private inFlight: { id: number; speechStart: number } | null = null;

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;

  // состояние VAD
  private floor = 0.004;
  private loud = 0;
  private silence = 0;
  private voiced = 0;
  private frames: Float32Array[] = [];
  private ring: Float32Array[] = [];
  private inSpeech = false;
  private speechStart = 0;

  // ---- модель -----------------------------------------------------------------

  /** Загрузить (или переключить) модель. Повторный вызов с той же моделью — no-op. */
  loadModel(model: AsrModel) {
    if (this.model() === model && (this.state() === 'ready' || this.state() === 'loading')) return;
    this.ensureWorker();
    this.model.set(model);
    this.state.set('loading');
    this.error.set('');
    this.progress.set({ loaded: 0, total: 0 });
    this.worker!.postMessage({ type: 'load', model });
  }

  private ensureWorker() {
    if (this.worker) return;
    this.worker = new Worker(new URL('./asr.worker', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }) => {
      switch (data.type) {
        case 'progress':
          this.progress.set({ loaded: data.loaded, total: data.total });
          break;
        case 'ready':
          this.device.set(data.device);
          this.state.set('ready');
          this.pump();
          break;
        case 'result': {
          const job = this.inFlight;
          this.inFlight = null;
          this.pending.update(n => Math.max(0, n - 1));
          if (job && data.text) this.onResult?.({ text: data.text, ms: data.ms, speechStart: job.speechStart });
          this.pump();
          break;
        }
        case 'error':
          if (data.id !== undefined) {
            // ошибка на одной фразе — пропускаем её и продолжаем
            this.inFlight = null;
            this.pending.update(n => Math.max(0, n - 1));
            this.pump();
          } else {
            this.state.set('error');
            this.error.set(data.message || 'Не удалось загрузить модель');
          }
          break;
      }
    };
    this.worker.onerror = (e) => {
      this.state.set('error');
      this.error.set(e.message || 'Ошибка распознавания');
    };
  }

  // Фразы распознаются строго по очереди: параллельные прогоны одной модели
  // в воркере только мешают друг другу и путают порядок результатов.
  private pump() {
    if (this.inFlight || this.state() !== 'ready' || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.inFlight = { id: job.id, speechStart: job.speechStart };
    this.worker!.postMessage({ type: 'transcribe', id: job.id, audio: job.audio }, [job.audio.buffer]);
  }

  // ---- микрофон ---------------------------------------------------------------

  /** Включить микрофон. Нужно вызывать из обработчика клика (политика автозапуска звука). */
  async startMic(): Promise<boolean> {
    if (this.mic() === 'on') return true;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.mic.set('error');
      this.error.set('Браузер не даёт доступ к микрофону. Нужен HTTPS или localhost.');
      return false;
    }
    this.mic.set('asking');
    try {
      // Эхоподавление важно: иначе микрофон слышит звуки самой игры (выстрелы, взрывы).
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (e) {
      const name = (e as DOMException)?.name;
      this.mic.set(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error');
      this.error.set(name === 'NotFoundError' ? 'Микрофон не найден' : '');
      return false;
    }
    try {
      this.ctx = new AudioContext();
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(this.ctx, 'inkling-capture');
      // Узел нужно подключить к выходу, иначе браузер его не «тянет»; громкость 0 — себя не слышим.
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      src.connect(this.node).connect(mute).connect(this.ctx.destination);
      this.node.port.onmessage = (e) => this.onFrame(e.data as Float32Array);
      this.resetVad();
      this.mic.set('on');
      return true;
    } catch (e) {
      this.stopMic();
      this.mic.set('error');
      this.error.set(e instanceof Error ? e.message : 'Не удалось включить микрофон');
      return false;
    }
  }

  stopMic() {
    this.node?.port.close();
    this.node?.disconnect();
    this.stream?.getTracks().forEach(t => t.stop());
    void this.ctx?.close();
    this.node = null;
    this.stream = null;
    this.ctx = null;
    if (this.mic() === 'on' || this.mic() === 'asking') this.mic.set('off');
    this.level.set(0);
    this.speaking.set(false);
    this.queue = [];
    this.resetVad();
  }

  private resetVad() {
    this.loud = this.silence = this.voiced = 0;
    this.frames = [];
    this.ring = [];
    this.inSpeech = false;
    this.speaking.set(false);
  }

  private onFrame(f: Float32Array) {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
    const rms = Math.sqrt(sum / f.length);
    // Индикатор: корень растягивает тихие уровни, чтобы полоска «жила» и от негромкой речи.
    this.level.set(Math.min(1, Math.sqrt(rms) * 3.2));

    // Пороги считаются от уровня фонового шума: в тихой комнате срабатываем на
    // шёпот, в шумной — только на голос заметно громче фона.
    const startTh = Math.max(this.floor * 3.2, 0.012);
    const endTh = Math.max(this.floor * 2, 0.008);

    if (!this.inSpeech) {
      this.ring.push(f);
      if (this.ring.length > PRE_ROLL) this.ring.shift();
      this.floor = Math.max(0.002, this.floor * 0.97 + rms * 0.03);
      this.loud = rms > startTh ? this.loud + 1 : 0;
      if (this.loud >= START_FRAMES && this.listening) {
        this.inSpeech = true;
        this.speechStart = performance.now() - this.loud * FRAME_MS;
        this.frames = [...this.ring];
        this.voiced = this.loud;
        this.silence = 0;
        this.speaking.set(true);
      }
      return;
    }

    this.frames.push(f);
    if (rms > endTh) {
      this.voiced++;
      this.silence = 0;
    } else {
      this.silence++;
    }
    if (this.silence >= END_SILENCE || this.frames.length >= MAX_FRAMES) this.finishSpeech();
  }

  private finishSpeech() {
    const frames = this.frames;
    const voiced = this.voiced;
    const start = this.speechStart;
    this.inSpeech = false;
    this.speaking.set(false);
    this.frames = [];
    this.ring = [];
    this.loud = 0;
    if (voiced < MIN_VOICED || !this.listening || !this.ctx) return;
    // Хвост тишины подрезаем, оставляя ~160 мс: Whisper лучше распознаёт без длинных пауз.
    const keep = frames.slice(0, Math.max(1, frames.length - this.silence + 8));
    const audio = downsample(keep, this.ctx.sampleRate);
    this.queue.push({ id: ++this.seq, audio, speechStart: start });
    // Если очередь копится (медленный CPU), старые фразы уже неактуальны — слова улетели.
    while (this.queue.length > 2) this.queue.shift();
    this.pending.set(this.queue.length + (this.inFlight ? 1 : 0));
    this.pump();
  }
}

/** Склеить кадры и пересэмплировать в 16 кГц (усреднением — заодно фильтр от наложения частот). */
function downsample(frames: Float32Array[], rate: number): Float32Array {
  const total = frames.reduce((s, f) => s + f.length, 0);
  const ratio = rate / TARGET_RATE;
  const out = new Float32Array(Math.floor(total / ratio));
  let fi = 0, off = 0;
  const at = (k: number) => {
    while (fi < frames.length && k - off >= frames[fi].length) { off += frames[fi].length; fi++; }
    return fi < frames.length ? frames[fi][k - off] : 0;
  };
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let k = a; k < b; k++) s += at(k);
    out[i] = s / (b - a);
  }
  return out;
}
