import { signal } from '@angular/core';
import { GameEvent, GameWord } from '../../core/models';
import { pictureSrc } from '../../shared/word-picture';
import { loadImage, mix, roundRect, star } from '../shared/draw';
import { Sfx } from '../shared/sfx';
import { Slot, Typing } from './spelling';

// Движок «Звёздного диктанта». Как и «Словобой», всё поле — один <canvas> в
// логических координатах 800×600, HUD и меню — DOM поверх.
//
// Сцена — полёт вперёд: из точки схода (VP) навстречу кораблю летят
// астероиды-слова. Глубина задаётся перспективой 1/z: вдали астероид маленький
// и движется медленно, у корабля — большой и быстрый, поэтому опасность
// нарастает естественно. На астероиде — ряд ячеек под буквы: видна только
// первая, остальное игрок набирает по озвучке, и каждая буква летит снарядом.

export const W = 800;
export const H = 600;
const VP = { x: W / 2, y: 112 };   // точка схода: оттуда прилетают слова и звёзды
const NEAR_Y = 448;                // где астероид бьётся о щит корабля
const SHIP_Y = 530;
const INK = '#2a2733';
const PAPER = '#fffaf0';
const PALETTE = ['#ef6f6c', '#ffd166', '#7ec8e3', '#8cc084', '#f7a8b8', '#b886c8', '#f4a259'];
const ROCK_COLORS = ['#9c8fb8', '#a8927f', '#8199b0', '#b08aa0', '#8fa38a', '#a39a86'];
const BOOMS = ['БАХ!', 'БУМ!', 'ПАФ!', 'POW!', 'BOOM!', 'ZAP!', 'ВЖУХ!'];
const LANES = [-0.85, -0.45, 0, 0.45, 0.85];
// Ячейки букв при масштабе 1: ширина, высота, зазор; пробел/дефис — уже.
const TILE = 26;
const TILE_H = 32;
const GAP = 3;
const SEP = 12;
const TILE_FONT = '700 22px Neucha, Nunito, sans-serif';

/** Слово, готовое к вылету: звук уже синтезирован (или не получился — тогда audio=false). */
export interface Incoming { word: GameWord; voice: string; audio: boolean }

export interface EngineOptions {
  lives: number;
  /** Множитель скорости из админки. */
  speed: number;
  sfx: Sfx;
  takeWord: () => Incoming | null;
  /** Озвучить слово: при взятии на прицел и по пробелу (repeat). */
  speak: (word: GameWord, voice: string, repeat: boolean) => void;
  isSpeaking: () => boolean;
  onGameOver: () => void;
}

interface Rock {
  uid: number;
  word: GameWord;
  voice: string;
  typing: Typing;
  lane: number;
  p: number;            // 0 — в точке схода, 1 — у корабля
  dur: number;          // секунд на подлёт
  focusAt: number;      // игровое время первого прицела (для реакции), -1 — ещё не был
  rot: number;
  wob: number;
  shape: number[];      // «комковатость» контура: множители радиуса по кругу
  craters: { a: number; d: number; r: number }[];
  cracks: { x: number; y: number }[][];
  color: string;
  hint: boolean;        // перевод показан
  autoHint: boolean;    // показан бесплатно: озвучка не удалась
  shown: number;        // сколько букв уже долетело до ячеек
  pop: Map<number, number>;  // ячейка → время, когда в неё легла буква (анимация)
  jolt: number;         // тряска от неверной буквы
  grace: number;        // мс отсрочки у щита, пока игрок допечатывает
  done: boolean;        // слово набрано, летят последние снаряды
  reward: number;
  // геометрия текущего кадра
  x: number; y: number; sc: number; k: number; rx: number; ry: number;
}

interface Shot { x: number; y: number; rock: Rock; slot: number; idx: number; ch: string; ok: boolean; trail: { x: number; y: number }[] }
interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; max: number;
  kind: 'dot' | 'star' | 'ring' | 'text' | 'shard' | 'letter' | 'img';
  color: string; size: number; rot: number; vr: number; g: number;
  text?: string; font?: string; pts?: number[]; img?: HTMLImageElement | null;
}
interface Banner { text: string; sub: string; until: number; born: number; color: string }
interface WarpStar { x: number; y: number; z: number; c: string }

export class StarDictationEngine {
  // Состояние для HUD (сигналы читает шаблон компонента).
  readonly score = signal(0);
  readonly lives = signal(3);
  readonly combo = signal(0);
  readonly level = signal(1);
  readonly hits = signal(0);
  readonly misses = signal(0);
  readonly running = signal(false);
  /** На экране пусто, а следующее слово ещё озвучивается — показываем «ловлю сигнал». */
  readonly waiting = signal(false);
  /** Есть слово на прицеле — HUD показывает кнопки «повтор» и «перевод». */
  readonly hasFocus = signal(false);

  bestCombo = 0;
  /** Неверные буквы за партию (в общей статистике — «мимо цели»). */
  wrongCalls = 0;
  hintsUsed = 0;
  repeats = 0;
  readonly events: GameEvent[] = [];
  /** Упущенные слова — показываем в итогах партии. */
  readonly missed: GameWord[] = [];
  startedAt = 0;
  playMs = 0;

  private ctx: CanvasRenderingContext2D;
  private rocks: Rock[] = [];
  private shots: Shot[] = [];
  private parts: Particle[] = [];
  private banner: Banner | null = null;
  private stars: WarpStar[] = Array.from({ length: 150 }, () => this.newStar(Math.random()));
  private focus: Rock | null = null;
  private speakAt = -1;
  private uid = 0;
  private now = 0;            // игровое время, мс (стоит на паузе)
  private wall = 0;           // реальное время для фоновой анимации
  private lastSpawn = -1e9;
  private lastClear = -1e9;
  private warp = 1;           // скорость звёзд; на паузе плавно гаснет
  private shake = 0;
  private flash = 0;
  private shield = 0;
  private shipX = W / 2;
  private roll = 0;
  private aim = 0;
  private recoil = 0;
  private raf = 0;
  private last = 0;
  private scale = 1;
  private over = false;
  private destroyed = false;

  constructor(private canvas: HTMLCanvasElement, private opt: EngineOptions) {
    this.ctx = canvas.getContext('2d')!;
    this.lives.set(opt.lives);
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Подогнать разрешение canvas под CSS-размер (вызывается из ResizeObserver). */
  resize(cssW: number, cssH: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.scale = (cssW / W) * dpr;
  }

  start() {
    this.rocks = [];
    this.shots = [];
    this.parts = [];
    this.events.length = 0;
    this.missed.length = 0;
    this.score.set(0);
    this.combo.set(0);
    this.level.set(1);
    this.hits.set(0);
    this.misses.set(0);
    this.lives.set(this.opt.lives);
    this.bestCombo = 0;
    this.wrongCalls = 0;
    this.hintsUsed = 0;
    this.repeats = 0;
    this.now = 0;
    this.playMs = 0;
    this.lastSpawn = -1e9;
    this.lastClear = -1e9;
    this.speakAt = -1;
    this.setFocus(null);
    this.over = false;
    this.startedAt = Date.now();
    this.running.set(true);
    this.showBanner('Поехали!', 'слушай и печатай слово', '#ffd166');
  }

  pause() { this.running.set(false); }
  resume() { if (!this.over) { this.running.set(true); this.last = performance.now(); } }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
  }

  // ---- управление ---------------------------------------------------------------

  /** Нажата буква. */
  type(ch: string) {
    if (!this.running() || this.over || !/^[a-z]$/i.test(ch)) return;
    let r = this.focus;
    // Пока у слова на прицеле не набрано ни буквы, первая буква может «перевести
    // прицел» на другое слово, которое с неё начинается (их первые буквы видны).
    if (!r || (r.typing.typed === '' && !r.typing.fits(ch))) {
      const alt = this.live().filter(x => x !== r && x.typing.typed === '' && x.typing.fits(ch)).sort((a, b) => b.p - a.p)[0];
      if (alt) {
        this.setFocus(alt);
        this.speakNow(alt);
        r = alt;
      }
    }
    if (!r) return;
    const idx = r.typing.typed.length;
    const res = r.typing.type(ch);
    const ok = res !== 'wrong';
    // Верная буква летит в свою ячейку, неверная — в ту, что ждёт букву (и отскакивает).
    // Ячейку считаем после type(): набор мог переключиться на омофон с другой раскладкой.
    const slot = r.typing.slotOfLetter(idx);
    this.shots.push({ x: this.gunX(), y: this.gunY(), rock: r, slot, idx, ch: ok ? r.typing.slots[slot].ch : ch, ok, trail: [] });
    this.recoil = 1;
    this.opt.sfx.letter(idx);
    if (!ok) {
      this.wrongCalls++;
      this.combo.set(0);
      return;
    }
    if (res === 'done') this.complete(r);
  }

  /** Пробел: повторить слово на прицеле (медленнее, если так настроено). */
  repeat() {
    if (!this.running() || !this.focus) return;
    this.repeats++;
    this.opt.speak(this.focus.word, this.focus.voice, true);
  }

  /** Произнести слово на прицеле ещё раз (после паузы) — в статистику повторов не идёт. */
  sayFocused() {
    if (this.running() && this.focus) this.opt.speak(this.focus.word, this.focus.voice, false);
  }

  /** Enter: показать перевод слова на прицеле — очки за слово уменьшатся вдвое. */
  hint() {
    const r = this.focus;
    if (!this.running() || !r || r.hint) return;
    r.hint = true;
    this.hintsUsed++;
  }

  /** Tab: перевести прицел на следующее слово (по близости к кораблю). */
  switchTarget() {
    if (!this.running()) return;
    const list = this.live().sort((a, b) => b.p - a.p);
    if (list.length < 2) return;
    const i = this.focus ? list.indexOf(this.focus) : -1;
    const next = list[(i + 1) % list.length];
    this.setFocus(next);
    this.speakNow(next);
  }

  // ---- прицел и озвучка ------------------------------------------------------------

  private live() { return this.rocks.filter(r => !r.done); }

  private setFocus(r: Rock | null) {
    if (r && this.focus === r) return;
    this.focus = r;
    this.hasFocus.set(!!r);
    if (r) {
      if (r.focusAt < 0) r.focusAt = this.now;
      this.opt.sfx.lock();
    }
  }

  private speakNow(r: Rock) {
    this.speakAt = -1;
    this.opt.speak(r.word, r.voice, false);
  }

  /** Прицел на самое опасное слово — с паузой, чтобы озвучка не наложилась на взрыв. */
  private refocus(delay: number) {
    const next = this.live().sort((a, b) => b.p - a.p)[0] ?? null;
    this.setFocus(next);
    this.speakAt = next ? this.now + delay : -1;
  }

  // ---- сложность ----------------------------------------------------------------
  // Уровень растёт каждые 6 слов: слова летят быстрее и их одновременно больше.
  // Время подлёта зависит от длины слова — длинное нужно успеть напечатать.
  private flightSeconds(letters: number) {
    const k = Math.max(0.45, 1 - (this.level() - 1) * 0.075);
    return ((7 + 0.8 * letters) * k + 1.2) / this.opt.speed;
  }
  private maxOnScreen() { return Math.min(1 + Math.floor(this.level() / 2), 4); }
  private spawnGap() { return Math.max(2200, 5600 - this.level() * 380) / this.opt.speed; }

  private spawn(): boolean {
    const inc = this.opt.takeWord();
    if (!inc) return false;
    const typing = new Typing(inc.word.en, inc.word.alts ?? []);
    // Полоса — подальше от слов, которые ещё далеко: иначе они слипнутся в точке схода.
    const busy = this.rocks.filter(r => r.p < 0.55).map(r => r.lane);
    const lanes = [...LANES].sort(() => Math.random() - 0.5);
    const lane = lanes.sort((a, b) => dist(b, busy) - dist(a, busy))[0];
    const n = 9 + Math.floor(Math.random() * 4);
    const rock: Rock = {
      uid: ++this.uid, word: inc.word, voice: inc.voice, typing, lane, p: 0,
      dur: this.flightSeconds(typing.letters.length), focusAt: -1,
      rot: (Math.random() - 0.5) * 0.1, wob: Math.random() * Math.PI * 2,
      shape: Array.from({ length: n }, () => 0.86 + Math.random() * 0.24),
      craters: Array.from({ length: 4 }, () => ({ a: Math.random() * Math.PI * 2, d: 0.35 + Math.random() * 0.45, r: 5 + Math.random() * 7 })),
      cracks: Array.from({ length: 4 }, () => crackPath()),
      color: ROCK_COLORS[this.uid % ROCK_COLORS.length],
      hint: !inc.audio, autoHint: !inc.audio, shown: 0, pop: new Map(), jolt: 0, grace: 0, done: false, reward: 0,
      x: VP.x, y: VP.y, sc: 0.5, k: 0, rx: 0, ry: 0,
    };
    this.rocks.push(rock);
    this.lastSpawn = this.now;
    if (!this.focus) {
      this.setFocus(rock);
      this.speakAt = this.now + 250; // дать астероиду показаться, потом произнести
    }
    return true;
  }

  // ---- игровой цикл -------------------------------------------------------------

  private loop(t: number) {
    if (this.destroyed) return;
    const dt = Math.min(0.05, (t - (this.last || t)) / 1000);
    this.last = t;
    this.wall += dt * 1000;
    if (this.running()) this.update(dt);
    this.updateFx(dt);
    this.draw();
    this.raf = requestAnimationFrame(this.loop);
  }

  private update(dt: number) {
    this.now += dt * 1000;
    this.playMs += dt * 1000;

    const alive = this.live().length;
    const due = alive === 0 ? this.now - this.lastClear > 700 : this.now - this.lastSpawn > this.spawnGap();
    if (alive < this.maxOnScreen() && due) {
      const ok = this.spawn();
      this.waiting.set(!ok && alive === 0);
    } else if (alive > 0) {
      this.waiting.set(false);
    }

    if (this.speakAt >= 0 && this.now >= this.speakAt) {
      this.speakAt = -1;
      if (this.focus) this.opt.speak(this.focus.word, this.focus.voice, false);
    }

    for (const r of this.rocks) {
      if (this.over) break; // последняя жизнь сгорела — остальное уже не считается
      if (r.done) continue;
      if (r.p >= 1) {
        // Отсрочка у щита: игрок уже печатает это слово — даём до секунды
        // допечатать, иначе обидно терять жизнь на последней букве.
        if (r === this.focus && r.typing.typed.length > 0 && r.grace < 1000) {
          r.grace += dt * 1000;
          continue;
        }
        this.crash(r);
        continue;
      }
      r.p = Math.min(1, r.p + dt / r.dur);
    }
    this.rocks = this.rocks.filter(r => r.uid > 0);
  }

  private complete(r: Rock) {
    r.done = true;
    const combo = this.combo() + 1;
    this.combo.set(combo);
    this.bestCombo = Math.max(this.bestCombo, combo);
    // Очки: уровень + длина слова + бонус за раннее попадание; ×1.25 без опечаток,
    // ×0.5 за подсказку-перевод, и до ×2 за комбо.
    let pts = 10 * this.level() + 3 * r.typing.letters.length + Math.round(20 * (1 - r.p));
    if (r.typing.wrong === 0) pts *= 1.25;
    if (r.hint && !r.autoHint) pts *= 0.5;
    r.reward = Math.round(pts * (1 + Math.min(combo - 1, 10) * 0.1));
    this.hits.update(v => v + 1);
    this.events.push({
      wordId: r.word.id, hit: true, reactionMs: Math.round(this.now - Math.max(0, r.focusAt)),
      heard: r.typing.log, at: Date.now(),
    });
    const lvl = 1 + Math.floor(this.hits() / 6);
    if (lvl > this.level()) {
      this.level.set(lvl);
      this.showBanner(`Уровень ${lvl}!`, 'слова летят быстрее', '#8cc084');
      this.opt.sfx.levelUp();
    }
    if (this.focus === r) this.refocus(450);
  }

  /** Последняя буква долетела — астероид разлетается, а над обломками — слово и перевод. */
  private explode(r: Rock) {
    const cx = r.x, cy = r.y;
    this.score.update(v => v + r.reward);
    for (let i = 0; i < 24; i++) {
      const a = Math.random() * Math.PI * 2, sp = 140 + Math.random() * 320;
      this.parts.push({ x: cx, y: cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, life: 0, max: 600 + Math.random() * 500,
        kind: i % 3 === 0 ? 'star' : 'dot', color: PALETTE[i % PALETTE.length], size: 4 + Math.random() * 6, rot: a, vr: (Math.random() - .5) * 10, g: 260 });
    }
    for (let i = 0; i < 9; i++) {
      const a = Math.random() * Math.PI * 2, sp = 120 + Math.random() * 220;
      this.parts.push({ x: cx + Math.cos(a) * r.rx * r.sc * 0.4, y: cy + Math.sin(a) * r.ry * r.sc * 0.4, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 0, max: 900 + Math.random() * 300, kind: 'shard', color: r.color, size: (10 + Math.random() * 14) * r.sc, rot: a, vr: (Math.random() - .5) * 9, g: 220,
        pts: Array.from({ length: 6 }, () => 0.6 + Math.random() * 0.5) });
    }
    this.parts.push({ x: cx, y: cy, vx: 0, vy: 0, life: 0, max: 420, kind: 'ring', color: '#ffd166', size: Math.max(r.rx, r.ry) * r.sc * 1.1, rot: 0, vr: 0, g: 0 });
    if (r.word.picture) {
      this.parts.push({ x: cx, y: cy - 20, vx: (Math.random() - .5) * 80, vy: -200, life: 0, max: 1000, kind: 'img', color: '', size: 80, rot: 0, vr: (Math.random() - .5) * 6, g: 300, img: loadImage(pictureSrc(r.word.picture)) });
    }
    // Правильное написание и перевод — главный «урок» момента: крупно и подольше.
    const ty = Math.min(cy, NEAR_Y - 40);
    this.parts.push({ x: cx, y: ty - 8, vx: 0, vy: -38, life: 0, max: 1700, kind: 'text', color: '#ffd166', size: 52, rot: (Math.random() - .5) * .1, vr: 0, g: 0, text: r.word.en, font: 'Caveat, Neucha, sans-serif' });
    this.parts.push({ x: cx, y: ty + 30, vx: 0, vy: -38, life: 0, max: 1700, kind: 'text', color: '#fff6e3', size: 24, rot: 0, vr: 0, g: 0, text: r.word.ru, font: 'Neucha, Caveat, sans-serif' });
    if (r.typing.text !== r.word.en) {
      this.parts.push({ x: cx, y: ty + 58, vx: 0, vy: -38, life: 0, max: 1700, kind: 'text', color: '#7ec8e3', size: 20, rot: 0, vr: 0, g: 0, text: `засчитано: ${r.typing.text}`, font: 'Neucha, Caveat, sans-serif' });
    }
    this.parts.push({ x: cx + (Math.random() > .5 ? 80 : -80), y: ty - 50, vx: 0, vy: -30, life: 0, max: 700, kind: 'text', color: '#ef6f6c', size: 32, rot: (Math.random() - .5) * .5, vr: 0, g: 0, text: BOOMS[Math.floor(Math.random() * BOOMS.length)] });
    this.parts.push({ x: cx, y: ty + 84, vx: 0, vy: -50, life: 0, max: 900, kind: 'text', color: '#fff', size: 26, rot: 0, vr: 0, g: 0, text: `+${r.reward}` });
    this.shake = Math.min(18, this.shake + 10);
    this.flash = Math.max(this.flash, 0.25);
    this.opt.sfx.smash();
    this.removeRock(r);
  }

  private crash(r: Rock) {
    this.combo.set(0);
    this.misses.update(v => v + 1);
    this.missed.push(r.word);
    this.events.push({ wordId: r.word.id, hit: false, reactionMs: 0, heard: r.typing.log, at: Date.now() });
    this.lives.update(v => v - 1);
    const cx = r.x, cy = r.y;
    for (let i = 0; i < 12; i++) {
      const a = -Math.PI * (0.05 + Math.random() * 0.9), sp = 120 + Math.random() * 260;
      this.parts.push({ x: cx + (Math.random() - .5) * r.rx * r.sc, y: cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 900,
        kind: 'shard', color: r.color, size: 12 + Math.random() * 14, rot: a, vr: (Math.random() - .5) * 10, g: 500,
        pts: Array.from({ length: 6 }, () => 0.6 + Math.random() * 0.5) });
    }
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 200;
      this.parts.push({ x: cx, y: cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 600, kind: 'dot', color: i % 2 ? '#ef6f6c' : '#ffd166', size: 3 + Math.random() * 5, rot: 0, vr: 0, g: 200 });
    }
    // Упущенное слово тоже учит: показываем его с переводом над местом удара.
    this.parts.push({ x: Math.max(140, Math.min(W - 140, cx)), y: NEAR_Y - 50, vx: 0, vy: -22, life: 0, max: 2400, kind: 'text', color: '#ff8a7a', size: 42, rot: 0, vr: 0, g: 0, text: r.word.en, font: 'Caveat, Neucha, sans-serif' });
    this.parts.push({ x: Math.max(140, Math.min(W - 140, cx)), y: NEAR_Y - 14, vx: 0, vy: -22, life: 0, max: 2400, kind: 'text', color: '#fff6e3', size: 22, rot: 0, vr: 0, g: 0, text: r.word.ru, font: 'Neucha, Caveat, sans-serif' });
    this.flash = 1;
    this.shield = 1;
    this.shake = Math.min(20, this.shake + 14);
    this.opt.sfx.crash();
    const wasFocus = this.focus === r;
    this.removeRock(r);
    if (wasFocus) this.refocus(700);
    if (this.lives() <= 0) {
      this.over = true;
      this.running.set(false);
      this.setFocus(null);
      this.opt.sfx.gameOver();
      // Даём досмотреть удар и правильный ответ, потом показываем итоги.
      setTimeout(() => this.opt.onGameOver(), 1000);
    }
  }

  private removeRock(r: Rock) {
    r.uid = -Math.abs(r.uid);
    this.rocks = this.rocks.filter(x => x.uid > 0);
    if (!this.rocks.some(x => !x.done)) this.lastClear = this.now;
  }

  private updateFx(dt: number) {
    for (const p of this.parts) {
      p.life += dt * 1000;
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
    }
    this.parts = this.parts.filter(p => p.life < p.max);
    this.shake *= Math.exp(-dt * 9);
    this.flash *= Math.exp(-dt * 4);
    this.shield *= Math.exp(-dt * 2.5);
    this.recoil *= Math.exp(-dt * 12);
    this.warp += ((this.running() ? 1 + this.level() * 0.06 : 0.15) - this.warp) * Math.min(1, dt * 2);

    // Звёзды летят навстречу из точки схода — ощущение полёта вперёд.
    for (const s of this.stars) {
      s.z -= dt * 0.22 * this.warp;
      if (s.z <= 0.04) Object.assign(s, this.newStar(1));
    }

    for (const r of this.rocks) {
      this.layout(r);
      r.jolt *= Math.exp(-dt * 7);
    }

    // Снаряды-буквы догоняют свою ячейку (астероид за это время сдвигается).
    for (const s of this.shots) {
      const r = s.rock;
      if (r.uid < 0) { s.idx = -1; continue; } // цель уже разбилась о щит
      const t = this.slotPos(r, s.slot);
      const dx = t.x - s.x, dy = t.y - s.y, d = Math.hypot(dx, dy);
      const step = 1700 * dt;
      s.trail.push({ x: s.x, y: s.y });
      if (s.trail.length > 8) s.trail.shift();
      if (d <= step + 6) {
        this.landShot(s, t);
        s.idx = -1;
      } else {
        s.x += (dx / d) * step;
        s.y += (dy / d) * step;
      }
    }
    this.shots = this.shots.filter(s => s.idx >= 0);

    // Корабль подруливает к слову на прицеле и наклоняется по ходу движения.
    const target = this.focus;
    const want = target ? Math.max(90, Math.min(W - 90, target.x)) : W / 2;
    const vx = (want - this.shipX) * Math.min(1, dt * 3);
    this.shipX += vx;
    this.roll += (Math.max(-0.35, Math.min(0.35, vx * 0.06)) - this.roll) * Math.min(1, dt * 6);
    const aimTo = target ? Math.atan2(target.y - (SHIP_Y - 40), target.x - this.shipX) + Math.PI / 2 : 0;
    this.aim += (Math.max(-1.15, Math.min(1.15, aimTo)) - this.aim) * Math.min(1, dt * 10);
  }

  private landShot(s: Shot, at: { x: number; y: number }) {
    const r = s.rock;
    if (!s.ok) {
      // Не та буква отскакивает от астероида и улетает, кувыркаясь.
      r.jolt = 1;
      const dir = Math.random() > 0.5 ? 1 : -1;
      this.parts.push({ x: at.x, y: at.y, vx: dir * (160 + Math.random() * 120), vy: -260 - Math.random() * 120, life: 0, max: 900,
        kind: 'letter', color: '#ef6f6c', size: 26 * r.sc, rot: 0, vr: dir * 12, g: 900, text: s.ch });
      for (let i = 0; i < 6; i++) {
        const a = Math.random() * Math.PI * 2;
        this.parts.push({ x: at.x, y: at.y, vx: Math.cos(a) * 120, vy: Math.sin(a) * 120, life: 0, max: 300, kind: 'dot', color: '#ff9b8c', size: 3, rot: 0, vr: 0, g: 0 });
      }
      this.opt.sfx.ricochet();
      return;
    }
    r.shown = Math.max(r.shown, s.idx + 1);
    r.pop.set(s.slot, this.wall);
    for (let i = 0; i < 7; i++) {
      const a = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 140;
      this.parts.push({ x: at.x, y: at.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 350, kind: i % 2 ? 'star' : 'dot', color: '#ffd166', size: 2.5 + Math.random() * 2.5, rot: a, vr: 6, g: 0 });
    }
    this.opt.sfx.tick(s.idx);
    if (r.done && r.shown >= r.typing.letters.length) this.explode(r);
  }

  // ---- геометрия ------------------------------------------------------------------

  /** Перспектива: доля пути p (время) → доля экрана k. Линейное приближение z даёт ускорение у корабля. */
  private layout(r: Rock) {
    const z = 3 - 2 * Math.min(1, r.p);
    r.k = (1 / z - 1 / 3) * 1.5;
    r.sc = 0.5 + 0.5 * r.k;
    const sw = slotsWidth(r.typing.slots);
    r.rx = Math.max(52, sw / 2 + 26);
    // Высота растёт вместе с шириной: при постоянной высоте длинное слово («advertisement»)
    // превращало астероид в плоскую сигару. Потолок — чтобы глыба не закрывала полэкрана.
    r.ry = Math.min(92, Math.max(46, r.rx * 0.55));
    const half = r.rx * r.sc + 8;
    r.x = Math.max(half, Math.min(W - half, VP.x + r.lane * (60 + 270 * r.k)));
    // К щиту приходит нижний край, а не центр: крупная глыба бьётся о щит там же, где мелкая,
    // и не наползает на корабль.
    r.y = VP.y + (NEAR_Y - VP.y) * r.k - (r.ry - 46) * r.sc;
    if (r.p >= 1 && r.grace > 0) r.x += Math.sin(this.wall / 30) * 3; // дрожит у щита
  }

  private slotPos(r: Rock, slot: number) {
    const slots = r.typing.slots;
    let x = -slotsWidth(slots) / 2;
    for (let i = 0; i < slot; i++) x += (slots[i].letter ? TILE : SEP) + GAP;
    x += (slots[slot]?.letter ? TILE : SEP) / 2;
    return { x: r.x + x * r.sc, y: r.y };
  }

  private gunX() { return this.shipX + Math.sin(this.aim + this.roll) * 46; }
  private gunY() { return SHIP_Y - 30 - Math.cos(this.aim + this.roll) * 46; }

  private newStar(z: number): WarpStar {
    const a = Math.random() * Math.PI * 2, d = 0.08 + Math.random();
    return { x: Math.cos(a) * d, y: Math.sin(a) * d * 0.8, z, c: Math.random() < 0.15 ? PALETTE[Math.floor(Math.random() * PALETTE.length)] : '#fff6d8' };
  }

  private showBanner(text: string, sub: string, color: string) {
    this.banner = { text, sub, color, born: this.wall, until: this.wall + 1700 };
  }

  // ---- отрисовка ----------------------------------------------------------------

  private draw() {
    const c = this.ctx;
    c.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    const sx = (Math.random() - .5) * this.shake, sy = (Math.random() - .5) * this.shake;
    c.save();
    c.translate(sx, sy);
    this.drawSpace(c);
    const order = [...this.rocks].sort((a, b) => a.p - b.p);
    for (const r of order) this.drawRock(c, r);
    this.drawLock(c);
    this.drawShield(c);
    this.drawShip(c);
    for (const s of this.shots) this.drawShot(c, s);
    for (const p of this.parts) this.drawParticle(c, p);
    if (this.waiting() && this.running()) this.drawWaiting(c);
    c.restore();
    if (this.flash > 0.02) {
      c.fillStyle = `rgba(239,111,108,${this.flash * 0.3})`;
      c.fillRect(0, 0, W, H);
    }
    this.drawBanner(c);
  }

  private drawSpace(c: CanvasRenderingContext2D) {
    const g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0f0d2b');
    g.addColorStop(0.55, '#221a4d');
    g.addColorStop(1, '#3d2866');
    c.fillStyle = g;
    c.fillRect(-20, -20, W + 40, H + 40);
    // Туманности: мягкие цветные пятна, медленно «дышат».
    const neb = (x: number, y: number, r: number, col: string, a: number) => {
      const n = c.createRadialGradient(x, y, 0, x, y, r);
      n.addColorStop(0, `rgba(${col},${a})`);
      n.addColorStop(1, `rgba(${col},0)`);
      c.fillStyle = n;
      c.fillRect(x - r, y - r, r * 2, r * 2);
    };
    const br = 0.03 * Math.sin(this.wall / 2600);
    neb(190, 150, 230, '233,112,154', 0.16 + br);
    neb(640, 250, 260, '31,168,154', 0.14 - br);
    neb(VP.x, VP.y, 160, '255,209,102', 0.12);
    // Звёзды-штрихи: длина растёт по мере приближения.
    c.lineCap = 'round';
    for (const s of this.stars) {
      const p1 = proj(s.x, s.y, s.z), p0 = proj(s.x, s.y, s.z + 0.05 * this.warp);
      const near = 1 - s.z;
      c.globalAlpha = Math.min(1, near * 1.6);
      c.strokeStyle = s.c;
      c.lineWidth = 0.6 + near * 2.4;
      c.beginPath(); c.moveTo(p0.x, p0.y); c.lineTo(p1.x, p1.y); c.stroke();
    }
    c.globalAlpha = 1;
    // Планета с кольцом слева и луна справа — далёкий фон, чуть плывут.
    const drift = Math.sin(this.wall / 9000) * 6;
    this.drawPlanet(c, 92 + drift, 182, 44);
    c.lineWidth = 3;
    c.strokeStyle = INK;
    c.fillStyle = '#ffe9a8';
    c.beginPath(); c.arc(712 - drift, 82, 20, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = '#f2d27e';
    for (const [x, y, r] of [[-6, -5, 4], [6, 5, 3], [-2, 9, 2.5]]) { c.beginPath(); c.arc(712 - drift + x, 82 + y, r, 0, Math.PI * 2); c.fill(); }
  }

  private drawPlanet(c: CanvasRenderingContext2D, x: number, y: number, r: number) {
    c.save();
    c.translate(x, y);
    c.rotate(-0.35);
    c.lineWidth = 3;
    c.strokeStyle = INK;
    // Задняя половина кольца — до планеты, передняя — после: кольцо «обнимает» шар.
    c.strokeStyle = '#ffd166';
    c.lineWidth = 6;
    c.beginPath(); c.ellipse(0, 0, r * 1.75, r * 0.42, 0, Math.PI, Math.PI * 2); c.stroke();
    c.fillStyle = '#b886c8';
    c.strokeStyle = INK;
    c.lineWidth = 3;
    c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
    c.save();
    c.clip();
    c.fillStyle = 'rgba(255,255,255,.22)';
    for (const [yy, hh] of [[-24, 9], [-6, 6], [12, 10]]) c.fillRect(-r, yy, r * 2, hh);
    c.restore();
    c.stroke();
    c.strokeStyle = '#ffd166';
    c.lineWidth = 6;
    c.beginPath(); c.ellipse(0, 0, r * 1.75, r * 0.42, 0, 0, Math.PI); c.stroke();
    c.strokeStyle = INK;
    c.lineWidth = 2;
    c.beginPath(); c.ellipse(0, 0, r * 1.75 + 3, r * 0.42 + 3, 0, 0.05, Math.PI - 0.05); c.stroke();
    c.restore();
  }

  private drawRock(c: CanvasRenderingContext2D, r: Rock) {
    const focused = r === this.focus;
    const danger = r.done ? 0 : Math.max(0, (r.p - 0.72) / 0.28);
    const pulse = danger > 0 ? 0.5 + 0.5 * Math.sin(this.wall / 90) : 0;
    c.save();
    c.translate(r.x, r.y);
    c.globalAlpha = focused ? 1 : 0.55 + 0.45 * r.k;

    // Следы движения: несколько штрихов от астероида к точке схода.
    const dx = VP.x - r.x, dy = VP.y - r.y, dl = Math.hypot(dx, dy) || 1;
    c.strokeStyle = 'rgba(255,246,216,.35)';
    c.lineCap = 'round';
    c.lineWidth = 2;
    for (const off of [-0.6, 0, 0.6]) {
      const ox = -dy / dl * off * r.ry * r.sc, oy = dx / dl * off * r.ry * r.sc;
      const len = (20 + 50 * r.k) * (r.done ? 0 : 1);
      c.beginPath();
      c.moveTo(ox + dx / dl * r.ry * r.sc * 0.9, oy + dy / dl * r.ry * r.sc * 0.9);
      c.lineTo(ox + dx / dl * (r.ry * r.sc + len), oy + dy / dl * (r.ry * r.sc + len));
      c.stroke();
    }

    c.scale(r.sc, r.sc);
    // Тело астероида: «комковатый» контур, кратеры, блик, трещины по мере набора.
    c.save();
    c.rotate(r.rot + Math.sin(this.wall / 900 + r.wob) * 0.04);
    const pts = r.shape.map((m, i) => {
      const a = (i / r.shape.length) * Math.PI * 2;
      return { x: Math.cos(a) * r.rx * m, y: Math.sin(a) * r.ry * m };
    });
    c.beginPath();
    for (let i = 0; i <= pts.length; i++) {
      const p = pts[i % pts.length], q = pts[(i + 1) % pts.length];
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      if (i === 0) c.moveTo(mx, my);
      else c.quadraticCurveTo(p.x, p.y, mx, my);
    }
    c.closePath();
    c.fillStyle = r.color;
    c.fill();
    c.save();
    c.clip();
    c.fillStyle = 'rgba(255,255,255,.18)';
    c.beginPath(); c.ellipse(-r.rx * 0.3, -r.ry * 0.45, r.rx * 0.7, r.ry * 0.35, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = 'rgba(42,39,51,.18)';
    for (const k of r.craters) {
      c.beginPath(); c.ellipse(Math.cos(k.a) * r.rx * k.d, Math.sin(k.a) * r.ry * k.d, k.r * 1.3, k.r, 0, 0, Math.PI * 2); c.fill();
    }
    // Трещины проступают по мере того, как в ячейки ложатся буквы.
    const crackN = Math.floor((r.shown / Math.max(1, r.typing.letters.length)) * r.cracks.length);
    c.strokeStyle = 'rgba(42,39,51,.7)';
    c.lineWidth = 2.2;
    c.lineJoin = 'round';
    for (let i = 0; i < crackN; i++) {
      c.beginPath();
      r.cracks[i].forEach((p, j) => (j ? c.lineTo(p.x * r.rx, p.y * r.ry) : c.moveTo(p.x * r.rx, p.y * r.ry)));
      c.stroke();
    }
    c.restore();
    c.lineWidth = 3 + danger * 2 * pulse;
    c.strokeStyle = danger > 0 ? mix(INK, '#ef3b3b', danger * (0.4 + 0.6 * pulse)) : INK;
    c.stroke();
    c.restore();

    this.drawTiles(c, r, focused);

    if (r.hint) {
      // Перевод-подсказка — ярлычок под астероидом.
      c.font = '600 19px Neucha, Caveat, sans-serif';
      const label = r.autoHint ? `🔇 ${r.word.ru}` : r.word.ru;
      const tw = c.measureText(label).width + 20;
      c.fillStyle = PAPER;
      c.strokeStyle = INK;
      c.lineWidth = 2.5;
      roundRect(c, -tw / 2, r.ry - 4, tw, 28, 12);
      c.fill(); c.stroke();
      c.fillStyle = '#5d5866';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(label, 0, r.ry + 10);
    }

    if (focused) {
      // Прицел: уголки вокруг астероида, слегка «дышат».
      const bx = r.rx + 12 + Math.sin(this.wall / 160) * 3, by = r.ry + 10 + Math.sin(this.wall / 160) * 3, L = 16;
      c.strokeStyle = '#ffd166';
      c.lineWidth = 4;
      c.lineCap = 'round';
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        c.beginPath();
        c.moveTo(sx * bx, sy * by + -sy * L);
        c.lineTo(sx * bx, sy * by);
        c.lineTo(sx * bx + -sx * L, sy * by);
        c.stroke();
      }
      if (this.opt.isSpeaking()) this.drawSpeaker(c, -r.rx - 34, -r.ry + 4);
    }
    c.restore();
  }

  private drawTiles(c: CanvasRenderingContext2D, r: Rock, focused: boolean) {
    const slots = r.typing.slots;
    const shake = Math.sin(this.wall / 18) * 5 * r.jolt;
    let x = -slotsWidth(slots) / 2 + shake;
    let letterN = -1;
    c.font = TILE_FONT;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    slots.forEach((s, i) => {
      const w = s.letter ? TILE : SEP;
      const cx = x + w / 2;
      x += w + GAP;
      if (!s.letter) {
        // Пробел — просто промежуток, дефис и апостроф видны сразу.
        if (s.ch.trim()) {
          c.lineWidth = 4; c.strokeStyle = INK; c.strokeText(s.ch, cx, 0);
          c.fillStyle = PAPER; c.fillText(s.ch, cx, 0);
        }
        return;
      }
      letterN++;
      const filled = letterN < r.shown;
      const isNext = focused && letterN === r.typing.typed.length && !r.done;
      const since = r.pop.has(i) ? this.wall - r.pop.get(i)! : 1e9;
      const pop = since < 220 ? 1 + 0.35 * Math.sin((since / 220) * Math.PI) : 1;
      c.save();
      c.translate(cx, 0);
      c.scale(pop, pop);
      c.fillStyle = filled ? '#ffd166' : letterN === 0 ? PAPER : 'rgba(255,250,240,.82)';
      roundRect(c, -TILE / 2, -TILE_H / 2, TILE, TILE_H, 7);
      c.fill();
      c.lineWidth = 2.5;
      c.strokeStyle = isNext ? (r.jolt > 0.3 ? '#ef3b3b' : mix(INK, '#f4a259', 0.5 + 0.5 * Math.sin(this.wall / 120))) : INK;
      if (isNext) c.lineWidth = 3.5;
      c.stroke();
      if (filled) {
        c.fillStyle = INK;
        c.fillText(s.ch, 0, 1);
      } else if (letterN === 0) {
        // Первая буква видна с самого начала — бледно, пока её не напечатали.
        c.fillStyle = '#8a8398';
        c.fillText(s.ch, 0, 1);
      } else {
        c.strokeStyle = 'rgba(42,39,51,.35)';
        c.lineWidth = 2;
        c.beginPath(); c.moveTo(-7, 9); c.lineTo(7, 9); c.stroke();
      }
      c.restore();
    });
  }

  private drawSpeaker(c: CanvasRenderingContext2D, x: number, y: number) {
    c.save();
    c.translate(x, y);
    c.fillStyle = '#fff6e3';
    c.strokeStyle = INK;
    c.lineWidth = 2.5;
    c.beginPath();
    c.moveTo(-8, -5); c.lineTo(-2, -5); c.lineTo(5, -11); c.lineTo(5, 11); c.lineTo(-2, 5); c.lineTo(-8, 5); c.closePath();
    c.fill(); c.stroke();
    c.strokeStyle = '#ffd166';
    c.lineWidth = 3;
    c.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const ph = ((this.wall / 260 + i / 3) % 1);
      c.globalAlpha = 1 - ph;
      c.beginPath(); c.arc(6, 0, 6 + ph * 14, -0.7, 0.7); c.stroke();
    }
    c.restore();
  }

  /** Луч прицела от пушки к слову. */
  private drawLock(c: CanvasRenderingContext2D) {
    const r = this.focus;
    if (!r || !this.running()) return;
    const gx = this.gunX(), gy = this.gunY();
    c.save();
    c.strokeStyle = 'rgba(255,209,102,.45)';
    c.lineWidth = 2;
    c.setLineDash([4, 9]);
    c.lineDashOffset = -this.wall / 30;
    c.beginPath();
    c.moveTo(gx, gy);
    c.lineTo(r.x, r.y + r.ry * r.sc);
    c.stroke();
    c.restore();
  }

  private drawShield(c: CanvasRenderingContext2D) {
    c.save();
    const hit = this.shield;
    c.strokeStyle = hit > 0.05 ? `rgba(255,120,110,${0.25 + hit * 0.7})` : 'rgba(126,200,227,.22)';
    c.lineWidth = 3 + hit * 6;
    c.setLineDash([10, 8]);
    c.lineDashOffset = this.wall / 50;
    c.beginPath();
    c.ellipse(W / 2, SHIP_Y + 150, 470, 182, 0, Math.PI * 1.08, Math.PI * 1.92);
    c.stroke();
    c.restore();
  }

  private drawShip(c: CanvasRenderingContext2D) {
    const bob = Math.sin(this.wall / 420) * 3;
    c.save();
    c.translate(this.shipX, SHIP_Y + bob);
    c.rotate(this.roll);
    c.lineWidth = 3;
    c.strokeStyle = INK;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    // Пламя двух двигателей (мы видим корабль сзади).
    const fl = 14 + Math.sin(this.wall / 35) * 5 + (this.running() ? 6 : 0);
    for (const dx of [-30, 30]) {
      c.fillStyle = '#ffd166';
      c.beginPath(); c.moveTo(dx - 10, 20); c.quadraticCurveTo(dx, 20 + fl * 2, dx + 10, 20); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = '#ef6f6c';
      c.beginPath(); c.moveTo(dx - 5, 20); c.quadraticCurveTo(dx, 20 + fl, dx + 5, 20); c.closePath(); c.fill();
    }
    // Крылья.
    c.fillStyle = '#7ec8e3';
    for (const sx of [-1, 1]) {
      c.beginPath();
      c.moveTo(sx * 22, -6); c.lineTo(sx * 74, 14); c.lineTo(sx * 70, 26); c.lineTo(sx * 22, 20); c.closePath();
      c.fill(); c.stroke();
      c.fillStyle = '#ef6f6c';
      c.beginPath(); c.arc(sx * 72, 20, 6, 0, Math.PI * 2); c.fill(); c.stroke();
      c.fillStyle = '#7ec8e3';
    }
    // Гондолы двигателей.
    c.fillStyle = '#c9c9d6';
    for (const dx of [-30, 30]) { roundRect(c, dx - 11, 0, 22, 24, 8); c.fill(); c.stroke(); }
    // Пушка поворачивается к цели и откатывается при выстреле.
    c.save();
    c.translate(0, -30);
    c.rotate(this.aim);
    c.fillStyle = '#c9c9d6';
    roundRect(c, -7, -46 + this.recoil * 8, 14, 40, 5);
    c.fill(); c.stroke();
    c.fillStyle = '#ffd166';
    roundRect(c, -9, -50 + this.recoil * 8, 18, 9, 4);
    c.fill(); c.stroke();
    c.restore();
    // Корпус-капсула.
    c.fillStyle = '#fff6e3';
    c.beginPath(); c.ellipse(0, 0, 30, 34, 0, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = '#ef6f6c';
    c.save();
    c.beginPath(); c.ellipse(0, 0, 30, 34, 0, 0, Math.PI * 2); c.clip();
    c.fillRect(-30, 14, 60, 8);
    c.restore();
    // Колпак кабины и пилот-кот (со спины: затылок и уши).
    c.fillStyle = 'rgba(214,241,250,.9)';
    c.beginPath(); c.arc(0, -8, 20, Math.PI, 0); c.lineTo(20, 2); c.lineTo(-20, 2); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#f4a259';
    c.beginPath(); c.moveTo(-11, -14); c.lineTo(-13, -27); c.lineTo(-3, -19); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(11, -14); c.lineTo(13, -27); c.lineTo(3, -19); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.arc(0, -8, 12, 0, Math.PI * 2); c.fill(); c.stroke();
    c.strokeStyle = '#d9843c';
    c.lineWidth = 2.5;
    c.beginPath(); c.moveTo(-4, -17); c.lineTo(-3, -11); c.moveTo(4, -17); c.lineTo(3, -11); c.stroke();
    c.restore();
  }

  private drawShot(c: CanvasRenderingContext2D, s: Shot) {
    const col = s.ok ? '#ffd166' : '#ef6f6c';
    s.trail.forEach((p, i) => {
      c.globalAlpha = (i + 1) / s.trail.length * 0.5;
      c.fillStyle = col;
      c.beginPath(); c.arc(p.x, p.y, 2 + i * 0.7, 0, Math.PI * 2); c.fill();
    });
    c.globalAlpha = 1;
    // Снаряд — сама буква в светящейся плашке.
    c.save();
    c.translate(s.x, s.y);
    c.rotate(this.wall / 80);
    c.fillStyle = s.ok ? '#fff3b0' : '#ffd0c9';
    c.strokeStyle = INK;
    c.lineWidth = 2.5;
    star(c, 0, 0, 15, 6, 0);
    c.fill(); c.stroke();
    c.rotate(-this.wall / 80);
    c.fillStyle = INK;
    c.font = '700 17px Neucha, Nunito, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(s.ch, 0, 1);
    c.restore();
  }

  private drawParticle(c: CanvasRenderingContext2D, p: Particle) {
    const k = 1 - p.life / p.max;
    c.save();
    c.globalAlpha = Math.max(0, Math.min(1, k * 1.6));
    c.translate(p.x, p.y);
    c.rotate(p.rot);
    c.strokeStyle = INK;
    c.lineWidth = 2;
    switch (p.kind) {
      case 'dot':
        c.fillStyle = p.color;
        c.beginPath(); c.arc(0, 0, p.size * (0.5 + k * 0.5), 0, Math.PI * 2); c.fill();
        break;
      case 'star':
        c.fillStyle = p.color; star(c, 0, 0, p.size * 1.4, 5, 0); c.fill(); c.stroke();
        break;
      case 'shard': {
        const m = p.pts!;
        c.fillStyle = p.color;
        c.beginPath();
        m.forEach((v, i) => {
          const a = (i / m.length) * Math.PI * 2;
          const x = Math.cos(a) * p.size * v * 0.6, y = Math.sin(a) * p.size * v * 0.45;
          if (i) c.lineTo(x, y); else c.moveTo(x, y);
        });
        c.closePath(); c.fill(); c.stroke();
        break;
      }
      case 'ring':
        c.globalAlpha = k;
        c.strokeStyle = p.color; c.lineWidth = 7 * k + 1;
        c.beginPath(); c.arc(0, 0, p.size * (1.2 - k * 0.7), 0, Math.PI * 2); c.stroke();
        break;
      case 'img':
        if (p.img?.complete && p.img.naturalWidth) { const s = p.size * (0.6 + k * 0.4); c.drawImage(p.img, -s / 2, -s / 2, s, s); }
        break;
      case 'letter':
        c.font = `700 ${p.size}px Neucha, Nunito, sans-serif`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.lineWidth = 5;
        c.strokeText(p.text!, 0, 0);
        c.fillStyle = p.color;
        c.fillText(p.text!, 0, 0);
        break;
      case 'text': {
        const pop = Math.min(1, p.life / 120);
        c.scale(0.6 + pop * 0.4, 0.6 + pop * 0.4);
        c.font = `700 ${p.size}px ${p.font ?? 'Caveat, Neucha, sans-serif'}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.lineWidth = p.size > 30 ? 7 : 5;
        c.strokeStyle = INK;
        c.strokeText(p.text!, 0, 0);
        c.fillStyle = p.color;
        c.fillText(p.text!, 0, 0);
        break;
      }
    }
    c.restore();
  }

  private drawWaiting(c: CanvasRenderingContext2D) {
    const dots = '.'.repeat(1 + Math.floor(this.wall / 400) % 3);
    c.save();
    c.font = '600 22px Neucha, Caveat, sans-serif';
    c.textAlign = 'center';
    c.fillStyle = 'rgba(255,246,227,.8)';
    c.fillText(`ловлю сигнал${dots}`, W / 2, VP.y + 120);
    c.restore();
  }

  private drawBanner(c: CanvasRenderingContext2D) {
    const b = this.banner;
    if (!b || this.wall > b.until) return;
    const t = this.wall - b.born;
    const k = Math.min(1, t / 160) * Math.min(1, (b.until - this.wall) / 300);
    c.save();
    c.globalAlpha = k;
    c.translate(W / 2, H * 0.4);
    c.rotate(-0.04);
    const s = 0.7 + 0.3 * Math.min(1, t / 160) + (t < 300 ? Math.sin(t / 300 * Math.PI) * 0.08 : 0);
    c.scale(s, s);
    c.font = '700 64px Caveat, Neucha, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineWidth = 9;
    c.strokeStyle = INK;
    c.strokeText(b.text, 0, 0);
    c.fillStyle = b.color;
    c.fillText(b.text, 0, 0);
    c.font = '600 22px Neucha, Caveat, sans-serif';
    c.lineWidth = 5;
    c.strokeText(b.sub, 0, 44);
    c.fillStyle = '#fff';
    c.fillText(b.sub, 0, 44);
    c.restore();
  }
}

// ---- помощники ----------------------------------------------------------------

/** Проекция точки «в глубине» (z: 1 — далеко, 0 — у камеры) на экран из точки схода. */
function proj(x: number, y: number, z: number) {
  const s = 110 / Math.max(0.03, z);
  return { x: VP.x + x * s, y: VP.y + y * s };
}

function slotsWidth(slots: Slot[]): number {
  return slots.reduce((w, s, i) => w + (s.letter ? TILE : SEP) + (i ? GAP : 0), 0);
}

/** Насколько полоса далека от занятых (для выбора места нового слова). */
function dist(lane: number, busy: number[]): number {
  return busy.length ? Math.min(...busy.map(b => Math.abs(b - lane))) : 1;
}

/** Ломаная трещина в долях радиуса астероида: от края внутрь. */
function crackPath(): { x: number; y: number }[] {
  const a = Math.random() * Math.PI * 2;
  let x = Math.cos(a) * 0.95, y = Math.sin(a) * 0.95;
  const out = [{ x, y }];
  for (let i = 0; i < 3; i++) {
    const b = a + Math.PI + (Math.random() - 0.5) * 1.4;
    x += Math.cos(b) * 0.22;
    y += Math.sin(b) * 0.22;
    out.push({ x, y });
  }
  return out;
}
