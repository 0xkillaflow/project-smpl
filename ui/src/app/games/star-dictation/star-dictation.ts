import {
  AfterViewInit, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, HostListener, computed, effect, inject,
  input, output, signal, untracked, viewChild,
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Api } from '../../core/api.service';
import { GameDetail, GameWord, TtsSettings } from '../../core/models';
import { Sfx } from '../shared/sfx';
import { TtsService } from '../tts/tts.service';
import { H, Incoming, StarDictationEngine, W } from './engine';

type Phase = 'setup' | 'playing' | 'paused' | 'over';

interface Prefs { levels: string[]; muted: boolean }

const PREFS_KEY = 'inkling.starDictation';
const LEVELS = ['A1', 'A2', 'B1', 'B2'];
/** Сколько слов держать озвученными «про запас»: синтез одного слова — от 0,1 до 1 с. */
const READY_AHEAD = 3;

@Component({
  selector: 'app-star-dictation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe],
  templateUrl: './star-dictation.html',
  styleUrl: './star-dictation.scss',
})
export class StarDictation implements AfterViewInit {
  readonly detail = input.required<GameDetail>();
  /** Партия сохранена — страница обновляет статистику. */
  readonly finished = output<void>();

  protected readonly tts = inject(TtsService);
  private api = inject(Api);
  private destroyRef = inject(DestroyRef);

  private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private screen = viewChild.required<ElementRef<HTMLDivElement>>('screen');
  private keys = viewChild.required<ElementRef<HTMLInputElement>>('keys');

  protected readonly LEVELS = LEVELS;
  protected readonly phase = signal<Phase>('setup');
  protected readonly prefs = signal<Prefs>(loadPrefs());
  protected readonly saving = signal(false);
  protected readonly result = signal<{ isRecord: boolean; prevBest: number; error?: string } | null>(null);
  protected readonly startError = signal('');
  /** Сервер озвучки недоступен, и игрок выбрал голос браузера — только на эту страницу, админку не трогаем. */
  protected readonly fallback = signal(false);
  protected engine: StarDictationEngine | null = null;
  protected readonly sfx = new Sfx();

  /** Настройки озвучки с учётом запасного голоса. */
  protected readonly voice = computed<TtsSettings>(() => {
    const s = this.detail().tts;
    return this.fallback() ? { ...s, engine: 'browser' } : s;
  });
  protected readonly hearts = computed(() => Array.from({ length: this.detail().settings.lives }, (_, i) => i));
  protected readonly canStart = computed(() => this.tts.state() === 'ready' && this.prefs().levels.length > 0);

  // Очередь слов: сервер отдаёт пачку с учётом истории; из неё по READY_AHEAD
  // слов заранее озвучиваются, и в игру попадают только озвученные — так звук
  // звучит сразу, как слово берётся на прицел.
  private queue: GameWord[] = [];
  private ready: Incoming[] = [];
  private preparing = 0;
  private shown: number[] = [];
  private fetching: Promise<void> | null = null;
  private exhausted = false;
  /** Номер партии: озвучка, досинтезированная для прошлой партии, в новую не попадает. */
  private epoch = 0;

  constructor() {
    this.sfx.muted = this.prefs().muted;
    effect(() => {
      this.tts.configure(this.voice(), this.detail().ttsEngine);
      // Синтез на сервере — скачивать нечего, поэтому сразу проверяем, что озвучка отвечает
      // (один короткий запрос), а не ждём клика «включить озвучку», как при модели в браузере.
      // untracked: load() читает состояние озвучки, и без него ошибка перезапускала бы
      // эффект, а тот — проверку, по кругу.
      untracked(() => void this.tts.load());
    });
    // Пока звучит слово, взрывы и выстрелы приглушены — слово важнее.
    effect(() => this.sfx.duck(this.tts.speaking()));

    const onVis = () => { if (document.hidden && this.phase() === 'playing') this.pause(); };
    document.addEventListener('visibilitychange', onVis);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener('visibilitychange', onVis);
      // Ушли со страницы посреди партии — сохраняем то, что успели сыграть.
      if (this.phase() === 'playing' || this.phase() === 'paused') void this.save();
      this.engine?.destroy();
      this.epoch++;
      this.tts.stop();
      this.tts.cancelPending();
      this.sfx.close();
    });
  }

  ngAfterViewInit() {
    const s = this.detail().settings;
    this.engine = new StarDictationEngine(this.canvas().nativeElement, {
      lives: s.lives,
      speed: s.speed,
      sfx: this.sfx,
      takeWord: () => this.takeWord(),
      speak: (w, v, repeat) => this.speak(w, v, repeat),
      isSpeaking: () => this.tts.speaking(),
      onGameOver: () => this.gameOver(),
    });
    const ro = new ResizeObserver(([e]) => this.engine?.resize(e.contentRect.width, e.contentRect.width * (H / W)));
    ro.observe(this.screen().nativeElement);
    this.destroyRef.onDestroy(() => ro.disconnect());
  }

  // ---- настройки партии --------------------------------------------------------

  protected toggleLevel(l: string) {
    const cur = this.prefs().levels;
    this.updatePrefs({ levels: cur.includes(l) ? cur.filter(x => x !== l) : LEVELS.filter(x => x === l || cur.includes(x)) });
  }
  protected toggleMute() {
    this.updatePrefs({ muted: !this.prefs().muted });
    this.sfx.muted = this.prefs().muted;
  }
  private updatePrefs(p: Partial<Prefs>) {
    this.prefs.update(cur => ({ ...cur, ...p }));
    localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs()));
  }

  protected retryVoice() {
    this.tts.state.set('idle');
    void this.tts.load();
  }

  protected useBrowserVoice() { this.fallback.set(true); }

  protected async testVoice() {
    this.unlockAudio();
    const s = this.voice();
    try {
      await this.tts.say('hello', this.tts.pickVoice(), s.speed);
    } catch { /* ошибку уже показывает блок озвучки */ }
  }

  private unlockAudio() {
    this.sfx.unlock();
    this.tts.unlock();
  }

  // ---- ход партии ----------------------------------------------------------------

  protected async start() {
    if (!this.canStart() || !this.engine) return;
    // Фокус на поле ввода — синхронно, пока идёт клик: иначе телефон не откроет клавиатуру.
    this.focusKeys();
    this.unlockAudio();
    this.startError.set('');
    this.result.set(null);
    this.epoch++;
    this.tts.cancelPending();
    this.queue = [];
    this.ready = [];
    this.preparing = 0;
    this.shown = [];
    this.exhausted = false;
    try {
      await this.fill();
    } catch (e) {
      this.startError.set(e instanceof Error ? e.message : 'Не удалось загрузить слова');
      return;
    }
    if (!this.queue.length) {
      this.startError.set('Под выбранные уровни нет слов — выбери другие.');
      return;
    }
    this.prepareAhead();
    this.engine.start();
    this.phase.set('playing');
  }

  protected pause() {
    if (this.phase() !== 'playing') return;
    this.engine?.pause();
    this.tts.stop();
    this.phase.set('paused');
  }

  protected resume() {
    if (this.phase() !== 'paused') return;
    this.focusKeys();
    this.unlockAudio();
    this.engine?.resume();
    this.phase.set('playing');
    // После паузы слово могло забыться — напоминаем его.
    this.engine?.sayFocused();
  }

  /** Досрочно закончить партию из паузы. */
  protected quit() {
    this.engine?.pause();
    void this.gameOver();
  }

  protected toSetup() { this.phase.set('setup'); }

  protected repeat() { this.engine?.repeat(); this.focusKeys(); }
  protected hint() { this.engine?.hint(); this.focusKeys(); }

  private async gameOver() {
    this.phase.set('over');
    this.tts.stop();
    this.keys().nativeElement.blur();
    await this.save();
  }

  private async save() {
    const e = this.engine;
    if (!e || this.saving()) return;
    this.saving.set(true);
    const v = this.voice();
    try {
      const res = await this.api.saveGameSession(this.detail().game.key, {
        startedAt: e.startedAt,
        durationMs: Math.round(e.playMs),
        score: e.score(),
        hits: e.hits(),
        misses: e.misses(),
        wrongCalls: e.wrongCalls,
        bestCombo: e.bestCombo,
        level: e.level(),
        lives: this.detail().settings.lives,
        options: {
          levels: this.prefs().levels, hints: e.hintsUsed, repeats: e.repeats,
          tts: { engine: v.engine, voices: v.voices, mix: v.mixVoice, speed: v.speed, server: this.detail().ttsEngine },
        },
        events: e.events,
      });
      this.result.set({ isRecord: !!res.isRecord, prevBest: res.prevBest ?? 0 });
      if (res.saved) this.finished.emit();
    } catch (err) {
      this.result.set({ isRecord: false, prevBest: 0, error: err instanceof Error ? err.message : 'Не удалось сохранить партию' });
    } finally {
      this.saving.set(false);
    }
  }

  // ---- слова и озвучка -------------------------------------------------------------

  private speak(word: GameWord, voice: string, repeat: boolean) {
    const s = this.voice();
    this.tts.say(word.en, voice, repeat ? s.repeatSpeed : s.speed).catch(() => {});
    // Медленный вариант для повтора готовим заранее, пока игрок слушает первый.
    if (!repeat && s.repeatSpeed !== s.speed) this.tts.prepare(word.en, voice, s.repeatSpeed).catch(() => {});
  }

  private takeWord(): Incoming | null {
    const w = this.ready.shift() ?? null;
    this.prepareAhead();
    return w;
  }

  /** Держать READY_AHEAD слов озвученными заранее. */
  private prepareAhead() {
    const speed = this.voice().speed;
    while (this.preparing + this.ready.length < READY_AHEAD && this.queue.length) {
      const w = this.queue.shift()!;
      this.shown.push(w.id);
      const voice = this.tts.pickVoice();
      const epoch = this.epoch;
      this.preparing++;
      this.tts.prepare(w.en, voice, speed)
        .then(() => true, () => false) // не озвучилось — слово всё равно полетит, с переводом вместо звука
        .then(audio => {
          if (epoch !== this.epoch) return;
          this.preparing--;
          this.ready.push({ word: w, voice, audio });
          this.prepareAhead();
        });
    }
    if (this.queue.length < 6 && !this.exhausted) void this.fill().then(() => this.prepareAhead(), () => {});
  }

  private fill(): Promise<void> {
    if (this.fetching) return this.fetching;
    const p = this.prefs();
    const epoch = this.epoch;
    const key = this.detail().game.key;
    const inPlay = [...this.queue, ...this.ready.map(r => r.word)].map(w => w.id);
    const exclude = [...this.shown.slice(-150), ...inPlay];
    this.fetching = this.api.gameWords(key, { set: 'all', levels: p.levels, exclude, limit: 30 })
      .then(async words => {
        // Маленький набор мог закончиться — начинаем новый круг, разрешая повторы.
        if (!words.length && exclude.length) {
          words = await this.api.gameWords(key, { set: 'all', levels: p.levels, exclude: inPlay, limit: 30 });
        }
        if (epoch !== this.epoch) return;
        // Пусто и без исключений — слов под эти уровни нет совсем, не долбим сервер.
        if (!words.length) this.exhausted = true;
        this.queue.push(...words);
      })
      .finally(() => (this.fetching = null));
    return this.fetching;
  }

  // ---- клавиатура ----------------------------------------------------------------

  protected focusKeys() {
    this.keys().nativeElement.focus({ preventScroll: true });
  }

  /**
   * Буквы с телефонной клавиатуры: у виртуальных клавиатур keydown часто приходит
   * с key = «Unidentified», поэтому читаем само поле и сразу его очищаем.
   */
  protected onInput() {
    const el = this.keys().nativeElement;
    const v = el.value;
    el.value = '';
    if (this.phase() !== 'playing') return;
    for (const ch of v) {
      if (ch === ' ') this.engine?.repeat();
      else this.engine?.type(ch);
    }
  }

  @HostListener('document:keydown', ['$event'])
  protected onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    const trap = t === this.keys().nativeElement;
    if (!trap && (t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA' || t?.tagName === 'SELECT')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const ph = this.phase();
    if (ph === 'playing') {
      if (e.key === 'Escape') this.pause();
      else if (e.code === 'Space') this.engine?.repeat();
      else if (e.key === 'Enter') this.engine?.hint();
      else if (e.key === 'Tab') this.engine?.switchTarget();
      else if (/^[a-z]$/i.test(e.key)) {
        // С обычной клавиатуры букву берём здесь, а preventDefault не даёт ей
        // попасть ещё и в поле (onInput) — иначе выстрел был бы двойным.
        this.engine?.type(e.key);
        if (!trap) this.focusKeys();
      } else return;
      e.preventDefault();
    } else if (ph === 'paused') {
      if (e.key === 'Escape' || e.code === 'Space' || e.key === 'Enter') { this.resume(); e.preventDefault(); }
    } else if (e.key === 'Enter' && !this.saving() && (ph === 'setup' || ph === 'over')) {
      // Enter на кнопке и так нажмёт её — не запускаем партию дважды.
      if (t?.tagName === 'BUTTON') return;
      void this.start();
      e.preventDefault();
    }
  }

  protected accuracy() {
    const e = this.engine;
    if (!e) return 0;
    const n = e.hits() + e.misses();
    return n ? Math.round((e.hits() / n) * 100) : 0;
  }
}

function loadPrefs(): Prefs {
  const def: Prefs = { levels: ['A1', 'A2'], muted: false };
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      levels: Array.isArray(p.levels) ? LEVELS.filter(l => p.levels.includes(l)) : def.levels,
      muted: !!p.muted,
    };
  } catch {
    return def;
  }
}
