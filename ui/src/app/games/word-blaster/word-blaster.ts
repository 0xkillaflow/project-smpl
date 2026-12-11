import {
  AfterViewInit, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, HostListener, computed, effect, inject,
  input, output, signal, viewChild,
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Api } from '../../core/api.service';
import { GameDetail, GameWord } from '../../core/models';
import { AsrResult, AsrService } from '../asr/asr.service';
import { isNoise, matchTargets } from '../match';
import { WordPicture } from '../../shared/word-picture';
import { H, W, WordBlasterEngine } from './engine';
import { preloadPicture } from '../shared/draw';
import { Sfx } from '../shared/sfx';

type Phase = 'setup' | 'playing' | 'paused' | 'over';
type WordSet = 'pictures' | 'all';

interface Prefs { set: WordSet; levels: string[]; muted: boolean }

const PREFS_KEY = 'inkling.wordBlaster';
/** Модель, которую этот браузер уже скачивал: её можно грузить сразу при входе (из кэша это быстро). */
const CACHED_MODEL_KEY = 'inkling.asrModel';
const LEVELS = ['A1', 'A2', 'B1', 'B2'];

@Component({
  selector: 'app-word-blaster',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, WordPicture],
  templateUrl: './word-blaster.html',
  styleUrl: './word-blaster.scss',
})
export class WordBlaster implements AfterViewInit {
  readonly detail = input.required<GameDetail>();
  /** Партия сохранена — страница обновляет статистику. */
  readonly finished = output<void>();

  protected readonly asr = inject(AsrService);
  private api = inject(Api);
  private destroyRef = inject(DestroyRef);

  private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private screen = viewChild.required<ElementRef<HTMLDivElement>>('screen');

  protected readonly LEVELS = LEVELS;
  protected readonly phase = signal<Phase>('setup');
  protected readonly prefs = signal<Prefs>(loadPrefs());
  protected readonly testHeard = signal<{ text: string; ms: number } | null>(null);
  protected readonly saving = signal(false);
  protected readonly result = signal<{ isRecord: boolean; prevBest: number; error?: string } | null>(null);
  protected readonly startError = signal('');
  protected engine: WordBlasterEngine | null = null;
  protected readonly sfx = new Sfx();

  protected readonly hearts = computed(() => Array.from({ length: this.detail().settings.lives }, (_, i) => i));
  protected readonly modelMb = computed(() => {
    const p = this.asr.progress();
    return { loaded: p.loaded / 1048576, total: p.total / 1048576, pct: p.total ? Math.min(100, (p.loaded / p.total) * 100) : 0 };
  });
  protected readonly canStart = computed(() => this.asr.mic() === 'on' && this.asr.state() === 'ready' && this.prefs().levels.length > 0);

  // Очередь слов: сервер отдаёт пачку с учётом истории, клиент дозапрашивает,
  // когда остаётся мало, и передаёт уже показанные, чтобы не было повторов подряд.
  private queue: GameWord[] = [];
  private shown: number[] = [];
  private fetching: Promise<void> | null = null;

  constructor() {
    this.sfx.muted = this.prefs().muted;
    // Модель распознавания — из админки. Если браузер её уже скачивал, грузим
    // сразу (из кэша это пара секунд), иначе ждём, пока игрок включит микрофон.
    effect(() => {
      const model = this.detail().settings.asrModel;
      if (localStorage.getItem(CACHED_MODEL_KEY) === model) this.asr.loadModel(model);
    });
    effect(() => {
      if (this.asr.state() === 'ready' && this.asr.model()) localStorage.setItem(CACHED_MODEL_KEY, this.asr.model()!);
    });
    effect(() => { this.asr.listening = this.phase() === 'setup' || this.phase() === 'playing'; });
    this.asr.onResult = (r) => this.onSpeech(r);

    const onVis = () => { if (document.hidden && this.phase() === 'playing') this.pause(); };
    document.addEventListener('visibilitychange', onVis);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener('visibilitychange', onVis);
      // Ушли со страницы посреди партии — сохраняем то, что успели сыграть.
      if (this.phase() === 'playing' || this.phase() === 'paused') void this.save();
      this.engine?.destroy();
      this.asr.onResult = null;
      this.asr.stopMic();
      this.sfx.close();
    });
  }

  ngAfterViewInit() {
    const s = this.detail().settings;
    this.engine = new WordBlasterEngine(this.canvas().nativeElement, {
      lives: s.lives,
      speed: s.speed,
      sfx: this.sfx,
      takeWord: () => this.takeWord(),
      isBusy: () => this.asr.busy(),
      onGameOver: () => this.gameOver(),
    });
    const ro = new ResizeObserver(([e]) => this.engine?.resize(e.contentRect.width, e.contentRect.width * (H / W)));
    ro.observe(this.screen().nativeElement);
    this.destroyRef.onDestroy(() => ro.disconnect());
  }

  // ---- настройки партии --------------------------------------------------------

  protected setWordSet(set: WordSet) { this.updatePrefs({ set }); }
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
    // Сменился набор слов — заготовленная очередь больше не подходит.
    this.queue = [];
  }

  /** Микрофон и модель включаются по клику: браузер требует жест пользователя для звука. */
  protected async enableMic() {
    this.sfx.unlock();
    this.asr.loadModel(this.detail().settings.asrModel);
    await this.asr.startMic();
  }

  protected retryModel() {
    this.asr.state.set('idle');
    this.asr.loadModel(this.detail().settings.asrModel);
  }

  // ---- ход партии ----------------------------------------------------------------

  protected async start() {
    if (!this.canStart() || !this.engine) return;
    this.sfx.unlock();
    this.startError.set('');
    this.result.set(null);
    this.shown = [];
    this.queue = [];
    try {
      await this.fill();
    } catch (e) {
      this.startError.set(e instanceof Error ? e.message : 'Не удалось загрузить слова');
      return;
    }
    if (!this.queue.length) {
      this.startError.set('Под выбранные настройки нет слов — выбери другие уровни или «все слова».');
      return;
    }
    this.engine.start();
    this.phase.set('playing');
  }

  protected pause() {
    if (this.phase() !== 'playing') return;
    this.engine?.pause();
    this.phase.set('paused');
  }

  protected resume() {
    if (this.phase() !== 'paused') return;
    this.sfx.unlock();
    this.engine?.resume();
    this.phase.set('playing');
  }

  /** Досрочно закончить партию из паузы. */
  protected quit() {
    this.engine?.pause();
    void this.gameOver();
  }

  protected toSetup() { this.phase.set('setup'); this.testHeard.set(null); }

  private async gameOver() {
    this.phase.set('over');
    await this.save();
  }

  private async save() {
    const e = this.engine;
    if (!e || this.saving()) return;
    this.saving.set(true);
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
        options: { set: this.prefs().set, levels: this.prefs().levels, model: this.asr.model(), device: this.asr.device() },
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

  private onSpeech(r: AsrResult) {
    const phase = this.phase();
    if (phase === 'setup') {
      if (!isNoise(r.text)) this.testHeard.set({ text: r.text, ms: r.ms });
      return;
    }
    if (phase !== 'playing' || !this.engine) return;
    const hit = matchTargets(r.text, this.engine.targets(), this.detail().settings.tolerance);
    if (hit.length) this.engine.shoot(hit, r.text, r.speechStart);
    else if (!isNoise(r.text)) this.engine.wrong(r.text);
  }

  private takeWord(): GameWord | null {
    const w = this.queue.shift() ?? null;
    if (w) this.shown.push(w.id);
    if (this.queue.length < 8) void this.fill();
    this.queue.slice(0, 3).forEach(x => preloadPicture(x.picture));
    return w;
  }

  private fill(): Promise<void> {
    if (this.fetching) return this.fetching;
    const p = this.prefs();
    const exclude = [...this.shown.slice(-150), ...this.queue.map(w => w.id)];
    this.fetching = this.api.gameWords(this.detail().game.key, { set: p.set, levels: p.levels, exclude, limit: 30 })
      .then(async words => {
        // Маленький набор (например, только B2 с картинками) мог закончиться —
        // начинаем новый круг, разрешая повторы.
        if (!words.length && exclude.length) {
          words = await this.api.gameWords(this.detail().game.key, { set: p.set, levels: p.levels, exclude: this.queue.map(w => w.id), limit: 30 });
        }
        this.queue.push(...words);
        words.slice(0, 4).forEach(x => preloadPicture(x.picture));
      })
      .finally(() => (this.fetching = null));
    return this.fetching;
  }

  // ---- клавиатура ----------------------------------------------------------------

  @HostListener('document:keydown', ['$event'])
  protected onKey(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const ph = this.phase();
    if (e.code === 'Space' || e.key === 'Escape') {
      if (ph === 'playing') { this.pause(); e.preventDefault(); }
      else if (ph === 'paused' && e.code === 'Space') { this.resume(); e.preventDefault(); }
    } else if (e.key === 'Enter') {
      if (ph === 'setup' && this.canStart()) { void this.start(); e.preventDefault(); }
      else if (ph === 'over' && !this.saving()) { void this.start(); e.preventDefault(); }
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
  // По умолчанию все уровни: слов с картинками немного (~270), сужать их уровнем рано.
  const def: Prefs = { set: 'pictures', levels: [...LEVELS], muted: false };
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      set: p.set === 'all' ? 'all' : 'pictures',
      levels: Array.isArray(p.levels) ? LEVELS.filter(l => p.levels.includes(l)) : def.levels,
      muted: !!p.muted,
    };
  } catch {
    return def;
  }
}
