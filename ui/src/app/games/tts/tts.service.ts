import { Injectable, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { TtsSettings } from '../../core/models';
import { modelCache } from '../shared/model-cache';
import { voiceById } from './voices';

export type TtsState = 'idle' | 'loading' | 'ready' | 'error';

/** Озвученное слово: готовый звук (Kokoro на сервере) или текст для синтеза ОС (browser). */
export interface Clip {
  text: string;
  voice: string;
  speed: number;
  audio: Float32Array | null;
  sampleRate: number;
  /** Сколько ждали сервер, мс (0 — из кэша браузера или голос браузера). */
  ms: number;
}

interface Job {
  text: string;
  voice: string;
  speed: number;
  resolve: (c: Clip) => void;
  reject: (e: Error) => void;
}

const CACHE_LIMIT = 160;
/**
 * Готовый клип сервер отдаёт мгновенно, новый синтезирует за доли секунды — но может
 * стоять в очереди за предозвучкой словаря и другими учениками. 30 с — заведомо сбой.
 */
const CLIP_TIMEOUT_MS = 30_000;
/** Сколько клипов качать одновременно: больше не нужно — сервер всё равно синтезирует по очереди. */
const MAX_PARALLEL = 2;
/** Раньше модель Kokoro (88–311 МБ) жила в браузере — один раз чистим её из кэша. */
const PURGED_KEY = 'inkling.kokoroPurged';

/**
 * Озвучка слов для игр. Синтез идёт на сервере (Kokoro-82M в отдельном контейнере,
 * см. server/internal/tts), браузер получает готовый mp3 и только проигрывает его.
 * Раньше нейросеть работала прямо в браузере — сотни мегабайт загрузки, WebGPU/WASM
 * и зависания на части устройств; теперь клип весит несколько килобайт.
 *
 * Слова готовятся заранее (prepare) — пока астероид ещё далеко, — и хранятся
 * декодированными, поэтому в момент «прицела» звук играет без задержки. Адрес клипа
 * включает все его параметры и версию движка, поэтому браузер кэширует ответ навсегда:
 * слово, звучавшее раньше, не запрашивается у сервера вовсе.
 */
@Injectable({ providedIn: 'root' })
export class TtsService {
  private http = inject(HttpClient);

  readonly state = signal<TtsState>('idle');
  readonly error = signal('');
  /** Сейчас звучит слово — игра приглушает свои звуки. */
  readonly speaking = signal(false);
  /** Сколько ждали последний клип, мс — для админки и отладки. */
  readonly lastMs = signal(0);

  private settings: TtsSettings | null = null;
  private engine = '';
  private queue: Job[] = [];
  private active = 0;
  private cache = new Map<string, Promise<Clip>>();
  private decoder: OfflineAudioContext | null = null;

  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private playToken = 0;

  constructor() {
    purgeBrowserModel();
  }

  /**
   * Применить настройки из админки. engine — версия движка на сервере: она входит
   * в адрес клипа, чтобы после обновления модели браузер не играл старый звук из своего кэша.
   */
  configure(s: TtsSettings, engine = this.engine) {
    if (this.settings && (voiceKey(this.settings) !== voiceKey(s) || engine !== this.engine)) this.cache.clear();
    const switched = this.settings?.engine !== s.engine;
    this.settings = s;
    this.engine = engine;
    if (this.gain) this.gain.gain.value = s.volume;
    if (s.engine === 'browser') {
      const ok = typeof speechSynthesis !== 'undefined';
      this.state.set(ok ? 'ready' : 'error');
      this.error.set(ok ? '' : 'Браузер не умеет синтезировать речь');
    } else if (switched) {
      this.state.set('idle'); // переключились с голоса браузера обратно на Kokoro — проверим сервер заново
    }
  }

  /**
   * Проверить, что сервер озвучки отвечает: получить «hello» первым голосом пула.
   * Клип заранее озвучен сервером, так что обычно это один быстрый запрос.
   * Повторный вызов во время проверки или после успеха — no-op.
   */
  async load(): Promise<void> {
    const s = this.settings;
    if (!s || s.engine !== 'kokoro' || this.state() === 'loading' || this.state() === 'ready') return;
    this.state.set('loading');
    this.error.set('');
    try {
      await this.prepare('hello', s.voices[0] ?? 'af_heart', s.speed, true);
      if (this.settings === s) this.state.set('ready');
    } catch (e) {
      if (this.settings !== s) return;
      this.state.set('error');
      this.error.set(e instanceof Error ? e.message : 'Сервер озвучки не ответил');
    }
  }

  /** Аудио нужно «разблокировать» жестом пользователя (политика автозапуска звука). */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.settings?.volume ?? 1;
      this.gain.connect(this.ctx.destination);
    }
    void this.ctx.resume();
  }

  /** Случайный голос из пула админки. */
  pickVoice(): string {
    const v = this.settings?.voices ?? ['af_heart'];
    return v[Math.floor(Math.random() * v.length)];
  }

  /**
   * Подготовить звук слова. Повторный вызов с теми же параметрами отдаёт тот же
   * промис (кэш), urgent — поставить в начало очереди.
   */
  prepare(text: string, voice: string, speed: number, urgent = false): Promise<Clip> {
    const key = `${voice}|${speed}|${text}`;
    const hit = this.cache.get(key);
    if (hit) {
      if (urgent) this.bump(text, voice, speed);
      return hit;
    }
    let p: Promise<Clip>;
    if (this.settings?.engine === 'browser') {
      p = Promise.resolve({ text, voice, speed, audio: null, sampleRate: 0, ms: 0 });
    } else {
      p = new Promise<Clip>((resolve, reject) => {
        const job: Job = { text, voice, speed, resolve, reject };
        if (urgent) this.queue.unshift(job);
        else this.queue.push(job);
        this.pump();
      });
      // Неудачный клип не кэшируем — следующая попытка пусть спросит сервер заново.
      p.catch(() => this.cache.delete(key));
    }
    this.cache.set(key, p);
    if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
    return p;
  }

  /** Проиграть слово. Предыдущее обрывается: игроку важно последнее, что он просил. */
  async play(clip: Clip): Promise<void> {
    this.stop();
    const token = ++this.playToken;
    if (!clip.audio) return this.speakBrowser(clip, token);
    this.unlock();
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, clip.audio.length, clip.sampleRate);
    buf.copyToChannel(clip.audio as Float32Array<ArrayBuffer>, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain!);
    this.source = src;
    this.speaking.set(true);
    if (ctx.state !== 'running') void ctx.resume();
    await new Promise<void>(resolve => {
      // Страховка: если браузер так и не дал запустить звук, onended не придёт никогда,
      // а «говорит» осталось бы включённым — игра приглушена, повтор не работает.
      const t = setTimeout(resolve, (buf.duration + 1) * 1000);
      src.onended = () => { clearTimeout(t); resolve(); };
      src.start();
    });
    if (token === this.playToken) {
      this.speaking.set(false);
      this.source = null;
    }
  }

  /** Подготовить (если ещё нет) и сразу проиграть. */
  async say(text: string, voice: string, speed: number): Promise<Clip> {
    const clip = await this.prepare(text, voice, speed, true);
    await this.play(clip);
    return clip;
  }

  stop() {
    this.playToken++;
    try { this.source?.stop(); } catch { /* уже остановлен */ }
    this.source = null;
    if (typeof speechSynthesis !== 'undefined' && this.settings?.engine === 'browser') speechSynthesis.cancel();
    this.speaking.set(false);
  }

  /** Сбросить очередь подготовки (новая партия, ушли со страницы). Уже идущие запросы докачаются в кэш. */
  cancelPending() {
    for (const j of this.queue) j.reject(new Error('cancelled'));
    this.queue = [];
  }

  // ---- запросы к серверу ----------------------------------------------------------

  private bump(text: string, voice: string, speed: number) {
    const i = this.queue.findIndex(j => j.text === text && j.voice === voice && j.speed === speed);
    if (i > 0) this.queue.unshift(...this.queue.splice(i, 1));
  }

  private pump() {
    while (this.active < MAX_PARALLEL && this.queue.length) {
      const job = this.queue.shift()!;
      this.active++;
      this.fetchClip(job)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  private async fetchClip(job: Job): Promise<Clip> {
    const s = this.settings!;
    let params = new HttpParams().set('text', job.text).set('voice', job.voice).set('speed', job.speed);
    if (s.mixVoice && s.mixVoice !== job.voice) params = params.set('mix', s.mixVoice).set('ratio', s.mixRatio);
    if (this.engine) params = params.set('e', this.engine);
    const t0 = performance.now();
    let mp3: ArrayBuffer;
    try {
      mp3 = await firstValueFrom(this.http.get('/api/tts', { params, responseType: 'arraybuffer' }).pipe(timeout(CLIP_TIMEOUT_MS)));
    } catch (e) {
      throw new Error(errorText(e));
    }
    const ms = Math.round(performance.now() - t0);
    this.lastMs.set(ms);
    // Декодируем вне «живого» AudioContext: тот до первого клика заблокирован политикой автозапуска,
    // а слова готовятся заранее, ещё до него.
    this.decoder ??= new OfflineAudioContext(1, 1, 24000);
    const buf = await this.decoder.decodeAudioData(mp3);
    return { text: job.text, voice: job.voice, speed: job.speed, audio: trimSilence(buf.getChannelData(0), buf.sampleRate), sampleRate: buf.sampleRate, ms };
  }

  // ---- голос браузера (Web Speech API) -----------------------------------------

  private speakBrowser(clip: Clip, token: number): Promise<void> {
    if (typeof speechSynthesis === 'undefined') return Promise.resolve();
    const u = new SpeechSynthesisUtterance(clip.text);
    // Акцент берём от голоса Kokoro из пула: британский голос → en-GB.
    u.lang = voiceById(clip.voice)?.accent === 'gb' ? 'en-GB' : 'en-US';
    u.voice = pickSystemVoice(u.lang);
    u.rate = clip.speed;
    u.volume = Math.min(1, this.settings?.volume ?? 1);
    this.speaking.set(true);
    return new Promise<void>(resolve => {
      const done = () => {
        if (token === this.playToken) this.speaking.set(false);
        resolve();
      };
      u.onend = done;
      u.onerror = done;
      speechSynthesis.speak(u);
    });
  }
}

function voiceKey(s: TtsSettings) { return `${s.engine}|${s.mixVoice}|${s.mixRatio}`; }

/** Понятный текст ошибки: ответ сервера приходит как ArrayBuffer (запрос просил бинарный звук). */
function errorText(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 0) return 'Нет связи с сервером';
    try {
      const body = JSON.parse(new TextDecoder().decode(e.error as ArrayBuffer));
      if (body?.error) return body.error;
    } catch { /* не JSON */ }
    return `Сервер озвучки ответил ${e.status}`;
  }
  if (e instanceof Error && e.name === 'TimeoutError') return 'Сервер озвучки не ответил за 30 с';
  return e instanceof Error ? e.message : String(e);
}

/**
 * В mp3 по краям — тишина и тихий «вдох» модели, плюс задержка кодека. Для игры это
 * пауза между нажатием пробела и словом, поэтому края подрезаем, оставив короткие поля,
 * чтобы не съесть мягкие согласные (h, f, s).
 */
function trimSilence(a: Float32Array, rate: number): Float32Array {
  const th = 0.01;
  let s = 0, e = a.length - 1;
  while (s < a.length && Math.abs(a[s]) < th) s++;
  while (e > s && Math.abs(a[e]) < th) e--;
  if (s >= e) return a;
  const pad = Math.round(rate * 0.04);
  return a.slice(Math.max(0, s - pad), Math.min(a.length, e + pad * 2));
}

/** Лучший системный голос для языка: «естественные» онлайн-голоса звучат заметно чище. */
function pickSystemVoice(lang: string): SpeechSynthesisVoice | null {
  const all = speechSynthesis.getVoices().filter(v => v.lang.replace('_', '-').startsWith(lang));
  const score = (v: SpeechSynthesisVoice) =>
    (/natural|neural|premium|enhanced/i.test(v.name) ? 4 : 0) + (/google|samantha|daniel|serena|karen/i.test(v.name) ? 2 : 0) + (v.localService ? 0 : 1);
  return all.sort((a, b) => score(b) - score(a))[0] ?? null;
}

/**
 * Озвучка раньше работала в браузере, и у учеников в кэше осталась модель Kokoro —
 * до 310 МБ на устройство. Она больше не нужна: удаляем один раз, в фоне.
 */
function purgeBrowserModel() {
  if (localStorage.getItem(PURGED_KEY)) return;
  setTimeout(() => {
    void modelCache.purge('Kokoro-82M').then(n => {
      localStorage.setItem(PURGED_KEY, '1');
      localStorage.removeItem('inkling.ttsModel'); // метка «модель уже скачана» из прошлой версии
      if (n) console.info(`[tts] удалено файлов старой модели озвучки из кэша браузера: ${n}`);
    });
  }, 5000);
}
