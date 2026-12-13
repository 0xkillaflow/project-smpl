import { signal } from '@angular/core';
import { GameEvent, GameWord } from '../../core/models';
import { MatchTarget } from '../match';
import { pictureSrc } from '../../shared/word-picture';
import { loadImage, mix, roundRect, star } from '../shared/draw';
import { V3, norm } from '../shared/mesh3d';
import { Sfx } from '../shared/sfx';
import { Saucer, SaucerPose } from './saucer';

// Движок «Словобоя». Всё игровое поле рисуется на одном <canvas> в логических
// координатах 800×600 (масштабируется под размер «экрана телевизора»): так
// проще делать тряску, частицы и ровную анимацию, чем двигать DOM-элементы.
// HUD и экраны «старт / пауза / итоги» — обычный DOM поверх canvas.
//
// Над полем идут сутки: луна, потом солнце проходят дугой от левого края горизонта
// к правому, небо, холмы и трава плавно светлеют и темнеют. Сутки идут по реальному
// времени (wall), а не по игровому, — поэтому небо живёт и в меню, и на паузе.

export const W = 800;
export const H = 600;
const GROUND = H - 64;          // линия земли: слово, коснувшееся её, «сгорает»
const INK = '#2a2733';
const PAPER = '#fffaf0';
const PALETTE = ['#ef6f6c', '#ffd166', '#7ec8e3', '#8cc084', '#f7a8b8', '#b886c8', '#f4a259'];
const BOOMS = ['БАХ!', 'БУМ!', 'ПАФ!', 'POW!', 'BOOM!', 'ВЖУХ!'];
const SHIP_Y = GROUND - 38;     // центр тарелки: днище чуть над травой
// Сутки: полминуты на четверть круга — луна и солнце заметно ползут по небу, но не
// мельтешат за падающими словами. Игра открывается ночью, луна только что взошла.
const DAY_MS = 120_000;
const DAY_START = 0.08 * DAY_MS;
const HORIZON = GROUND - 40;    // откуда встают и куда садятся солнце и луна (за холмами)
const ARC_X = 330, ARC_Y = 390; // полуоси дуги: в зените светило ниже HUD со счётом, а не под ним

// Цвета неба, холмов и травы ночью (прежняя палитра игры) и днём; на восходе и закате
// середина и низ неба теплеют.
type RGB = [number, number, number];
const NIGHT = { top: rgb('#1d2350'), mid: rgb('#3b3772'), low: rgb('#6b4f87'), hills: rgb('#4c3f78'), ground: rgb('#5b9a68'), grass: rgb('#3f7a4c'), cloud: rgb('#463f7c') };
const DAY = { top: rgb('#5fb2e0'), mid: rgb('#9ed6ee'), low: rgb('#eef4dc'), hills: rgb('#93c3a0'), ground: rgb('#6cbf6f'), grass: rgb('#4c9a58'), cloud: rgb('#ffffff') };
const DUSK_MID = rgb('#f7a8b8'), DUSK_LOW = rgb('#f4a259');
// Облако — несколько кругов: [dx, dy, r].
const PUFFS = [[-34, 8, 17], [-14, -4, 24], [12, -8, 22], [32, 6, 16], [2, 10, 20]];

export interface EngineOptions {
  lives: number;
  /** Множитель скорости из админки. */
  speed: number;
  takeWord: () => GameWord | null;
  /** Распознавание сейчас занято (игрок говорит / модель считает) — даём словам «отсрочку». */
  isBusy: () => boolean;
  onGameOver: () => void;
  sfx: Sfx;
}

interface Falling {
  uid: number;
  word: GameWord;
  img: HTMLImageElement | null;
  lines: string[];
  x: number;          // центр карточки
  y: number;          // верх карточки
  w: number;
  h: number;
  vy: number;         // px/с
  born: number;       // игровое время появления, мс
  phase: number;      // фаза покачивания
  color: string;      // цвет парашюта
  targeted: boolean;  // в него уже летит снаряд — сбежать не может
  grace: number;      // сколько мс отсрочки уже потрачено у земли
}

interface Shot { x: number; y: number; target: number; trail: { x: number; y: number }[]; heard: string; reaction: number }
interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; max: number;
  kind: 'dot' | 'star' | 'ring' | 'text' | 'shard' | 'img' | 'drop';
  color: string; size: number; rot: number; vr: number; text?: string; img?: HTMLImageElement | null; g: number;
}
interface Bubble { text: string; ok: boolean; until: number; born: number }
interface Body { x: number; y: number; e: number }   // светило: место на экране и высота над горизонтом (−1..1)
interface Celestial { moon: Body; sun: Body; day: number; dusk: number }
interface Cloud { x: number; y: number; s: number; v: number }
interface Banner { text: string; sub: string; until: number; born: number; color: string }

export class WordBlasterEngine {
  // Состояние для HUD (сигналы читает шаблон компонента).
  readonly score = signal(0);
  readonly lives = signal(3);
  readonly combo = signal(0);
  readonly level = signal(1);
  readonly hits = signal(0);
  readonly misses = signal(0);
  readonly running = signal(false);

  bestCombo = 0;
  wrongCalls = 0;
  readonly events: GameEvent[] = [];
  /** Упущенные слова — показываем в итогах партии. */
  readonly missed: GameWord[] = [];
  startedAt = 0;
  playMs = 0;

  private ctx: CanvasRenderingContext2D;
  private words: Falling[] = [];
  private shots: Shot[] = [];
  private parts: Particle[] = [];
  private bubble: Bubble | null = null;
  private banner: Banner | null = null;
  private stars = Array.from({ length: 70 }, () => ({ x: Math.random() * W, y: Math.random() * (GROUND - 60), r: Math.random() * 1.6 + 0.4, p: Math.random() * 6 }));
  private clouds: Cloud[] = Array.from({ length: 4 }, (_, i) => ({ x: i * 270 + Math.random() * 90, y: 60 + Math.random() * 150, s: 0.7 + Math.random() * 0.5, v: 5 + Math.random() * 7 }));
  private cel = celestial(0);
  private light: V3 = lightFrom(this.cel, W / 2);
  private uid = 0;
  private now = 0;            // игровое время, мс (стоит на паузе)
  private wall = 0;           // реальное время для фоновой анимации
  private lastSpawn = -1e9;
  private shake = 0;
  private flash = 0;
  private shipX = W / 2;
  private aimX = W / 2;
  private aimAngle = 0;
  private recoil = 0;
  private roll = 0;
  private saucer = new Saucer({ x: W / 2, y: H / 2 });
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
    this.words = [];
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
    this.now = 0;
    this.playMs = 0;
    this.lastSpawn = -1e9;
    this.over = false;
    this.startedAt = Date.now();
    this.running.set(true);
    this.showBanner('Поехали!', 'называй слова по-английски', '#ffd166');
  }

  pause() { this.running.set(false); }
  resume() { if (!this.over) { this.running.set(true); this.last = performance.now(); } }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
  }

  /** Слова на экране, которые ещё можно сбить, — для сопоставления с речью. */
  targets(): MatchTarget[] {
    return this.words.filter(w => !w.targeted).map(w => ({ uid: w.uid, accept: w.word.accept }));
  }

  /** Выстрелить по словам. speechStart — когда игрок начал говорить (для честной реакции). */
  shoot(uids: number[], heard: string, speechStart: number) {
    const lag = Math.max(0, performance.now() - speechStart);
    for (const id of uids) {
      const w = this.words.find(x => x.uid === id);
      if (!w || w.targeted) continue;
      w.targeted = true;
      this.aimX = w.x;
      // Реакция — от появления слова до начала речи, а не до конца распознавания:
      // скорость модели не должна портить игроку статистику.
      const reaction = Math.max(0, this.now - w.born - lag);
      const m = this.saucer.muzzle(this.pose());
      this.shots.push({ x: m.x, y: m.y, target: w.uid, trail: [], heard, reaction });
      this.recoil = 1;
      this.opt.sfx.shoot();
    }
    this.say(heard, uids.length > 0);
  }

  /** Распознано, но ни с чем не совпало. */
  wrong(heard: string) {
    this.wrongCalls++;
    this.say(heard, false);
    this.opt.sfx.nope();
  }

  private say(text: string, ok: boolean) {
    this.bubble = { text, ok, born: this.wall, until: this.wall + (ok ? 1300 : 1900) };
  }

  private showBanner(text: string, sub: string, color: string) {
    this.banner = { text, sub, color, born: this.wall, until: this.wall + 1700 };
  }

  // ---- сложность ----------------------------------------------------------------
  // Уровень растёт каждые 6 сбитых слов. С уровнем слова падают быстрее и их
  // одновременно больше; на 1-м уровне на падение уходит ~16 с — хватает подумать.
  private fallSeconds() { return Math.max(6, 16 - (this.level() - 1) * 1.15) / this.opt.speed; }
  private maxOnScreen() { return Math.min(1 + Math.ceil(this.level() / 2), 5); }
  private spawnGap() { return Math.max(1500, 5200 - this.level() * 380) / this.opt.speed; }

  private spawn() {
    const word = this.opt.takeWord();
    if (!word) return;
    const img = word.picture ? loadImage(pictureSrc(word.picture)) : null;
    this.ctx.font = '600 22px Neucha, Caveat, sans-serif';
    const lines = wrap(this.ctx, word.ru, 180);
    const textW = Math.max(...lines.map(l => this.ctx.measureText(l).width));
    const w = Math.max(img ? 120 : 110, Math.min(220, textW + 30));
    const h = (img ? 92 : 14) + lines.length * 24 + 14;
    // Место по горизонтали — подальше от слов, которые ещё наверху, чтобы не слипались.
    let x = W / 2;
    for (let i = 0; i < 12; i++) {
      x = 70 + w / 2 + Math.random() * (W - 140 - w);
      if (this.words.every(o => o.y > 220 || Math.abs(o.x - x) > (o.w + w) / 2 + 16)) break;
    }
    this.words.push({
      uid: ++this.uid, word, img, lines, x, y: -h - 10, w, h,
      vy: (GROUND + h + 10) / this.fallSeconds(), born: this.now,
      phase: Math.random() * Math.PI * 2, color: PALETTE[this.uid % PALETTE.length], targeted: false, grace: 0,
    });
    this.lastSpawn = this.now;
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

    const active = this.words.length;
    if (active < this.maxOnScreen() && (active === 0 || this.now - this.lastSpawn > this.spawnGap())) this.spawn();

    for (const w of this.words) {
      if (this.over) break; // последняя жизнь сгорела — остальные слова уже не считаются
      const bottom = w.y + w.h;
      if (bottom >= GROUND) {
        // Отсрочка у земли: игрок уже говорит или модель ещё считает — даём до 1.5 с,
        // иначе задержка распознавания отнимала бы жизнь за правильный ответ.
        if (w.targeted || (this.opt.isBusy() && w.grace < 1500)) {
          w.grace += dt * 1000;
          w.y = GROUND - w.h;
          continue;
        }
        this.escape(w);
        continue;
      }
      w.y += w.vy * dt;
    }
    this.words = this.words.filter(w => w.uid > 0);

    for (const s of this.shots) {
      const w = this.words.find(x => x.uid === s.target);
      if (!w) { s.target = -1; continue; }
      const tx = w.x, ty = w.y + w.h / 2;
      const dx = tx - s.x, dy = ty - s.y;
      const d = Math.hypot(dx, dy);
      const step = 1500 * dt;
      s.trail.push({ x: s.x, y: s.y });
      if (s.trail.length > 10) s.trail.shift();
      if (d <= step + 16) {
        this.explode(w, s);
        s.target = -1;
      } else {
        s.x += (dx / d) * step;
        s.y += (dy / d) * step;
      }
    }
    this.shots = this.shots.filter(s => s.target !== -1);
  }

  private explode(w: Falling, s: Shot) {
    const cx = w.x, cy = w.y + w.h / 2;
    const progress = Math.min(1, (w.y + w.h) / GROUND);
    const combo = this.combo() + 1;
    this.combo.set(combo);
    this.bestCombo = Math.max(this.bestCombo, combo);
    // Очки: база за уровень + бонус за раннее попадание, умноженные на комбо (до ×2).
    const pts = Math.round((10 * this.level() + Math.round(25 * (1 - progress))) * (1 + Math.min(combo - 1, 10) * 0.1));
    this.score.update(v => v + pts);
    this.hits.update(v => v + 1);
    this.events.push({ wordId: w.word.id, hit: true, reactionMs: Math.round(s.reaction), heard: s.heard, at: Date.now() });

    const lvl = 1 + Math.floor(this.hits() / 6);
    if (lvl > this.level()) {
      this.level.set(lvl);
      this.showBanner(`Уровень ${lvl}!`, 'слова падают быстрее', '#8cc084');
      this.opt.sfx.levelUp();
    }

    // Эффекты: искры, звёзды, кольцо, обломки карточки, взлетающая картинка
    // и само английское слово — чтобы в момент успеха глаз видел правильный ответ.
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2, sp = 120 + Math.random() * 320;
      this.parts.push({ x: cx, y: cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, life: 0, max: 600 + Math.random() * 500,
        kind: i % 3 === 0 ? 'star' : 'dot', color: PALETTE[i % PALETTE.length], size: 4 + Math.random() * 6, rot: a, vr: (Math.random() - .5) * 10, g: 500 });
    }
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (Math.random() - .5) * 2.4, sp = 160 + Math.random() * 160;
      this.parts.push({ x: cx + (Math.random() - .5) * w.w * .6, y: cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 900,
        kind: 'shard', color: PAPER, size: 14 + Math.random() * 12, rot: Math.random() * 6, vr: (Math.random() - .5) * 12, g: 700 });
    }
    this.parts.push({ x: cx, y: cy, vx: 0, vy: 0, life: 0, max: 380, kind: 'ring', color: '#ffd166', size: Math.max(w.w, w.h) * .9, rot: 0, vr: 0, g: 0 });
    if (w.img) this.parts.push({ x: cx, y: w.y + 50, vx: (Math.random() - .5) * 120, vy: -240, life: 0, max: 900, kind: 'img', color: '', size: 84, rot: 0, vr: (Math.random() - .5) * 8, img: w.img, g: 520 });
    this.parts.push({ x: cx, y: cy - 10, vx: 0, vy: -70, life: 0, max: 1300, kind: 'text', color: '#ffd166', size: 46, rot: (Math.random() - .5) * .15, vr: 0, text: w.word.en, g: 0 });
    this.parts.push({ x: cx + (Math.random() > .5 ? 60 : -60), y: cy - 40, vx: 0, vy: -40, life: 0, max: 700, kind: 'text', color: '#ef6f6c', size: 30, rot: (Math.random() - .5) * .5, vr: 0, text: BOOMS[Math.floor(Math.random() * BOOMS.length)], g: 0 });
    this.parts.push({ x: cx, y: cy + 34, vx: 0, vy: -50, life: 0, max: 900, kind: 'text', color: '#fff', size: 26, rot: 0, vr: 0, text: `+${pts}`, g: 0 });

    this.shake = Math.min(18, this.shake + 11);
    this.opt.sfx.boom();
    w.uid = -w.uid;
    this.words = this.words.filter(x => x.uid > 0);
  }

  private escape(w: Falling) {
    w.uid = -w.uid;
    this.combo.set(0);
    this.misses.update(v => v + 1);
    this.missed.push(w.word);
    this.events.push({ wordId: w.word.id, hit: false, reactionMs: 0, heard: '', at: Date.now() });
    this.lives.update(v => v - 1);
    for (let i = 0; i < 14; i++) {
      const a = -Math.PI * (0.1 + Math.random() * 0.8), sp = 80 + Math.random() * 200;
      this.parts.push({ x: w.x + (Math.random() - .5) * w.w, y: GROUND, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 700,
        kind: 'drop', color: '#7a6f8a', size: 4 + Math.random() * 5, rot: 0, vr: 0, g: 700 });
    }
    // Правильный ответ всплывает над местом падения — упущенное слово тоже учит.
    this.parts.push({ x: w.x, y: GROUND - 40, vx: 0, vy: -25, life: 0, max: 2200, kind: 'text', color: '#ff8a7a', size: 38, rot: 0, vr: 0, text: w.word.en, g: 0 });
    this.flash = 1;
    this.shake = Math.min(18, this.shake + 7);
    this.opt.sfx.miss();
    if (this.lives() <= 0) {
      this.over = true;
      this.running.set(false);
      this.opt.sfx.gameOver();
      // Даём досмотреть брызги и ответ, потом показываем итоги.
      setTimeout(() => this.opt.onGameOver(), 900);
    }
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
    this.recoil *= Math.exp(-dt * 10);
    // Кораблик плавно доворачивает к цели, а без цели — к ближайшему падающему слову.
    // В меню слов нет — тарелка неспешно патрулирует, чтобы фон за меню был живым.
    const lowest = [...this.words].sort((a, b) => b.y - a.y)[0];
    if (lowest && this.shots.length === 0) this.aimX = lowest.x;
    else if (!lowest && !this.running()) this.aimX = W / 2 + Math.sin(this.wall / 5200) * 170;
    const prevX = this.shipX;
    this.shipX += (Math.max(70, Math.min(W - 70, this.aimX)) - this.shipX) * Math.min(1, dt * 3);
    // Крен по ходу движения: на скорости правый или левый край тарелки опускается.
    const vx = dt > 0 ? (this.shipX - prevX) / dt : 0;
    this.roll += (Math.max(-0.3, Math.min(0.3, vx * 0.0035)) - this.roll) * Math.min(1, dt * 5);
    const target = this.shots[0] ? this.words.find(w => w.uid === this.shots[0].target) : lowest;
    // Без цели ствол лениво водит по небу.
    const want = target ? Math.atan2((target.y + target.h / 2) - (SHIP_Y - 30), target.x - this.shipX) + Math.PI / 2 : Math.sin(this.wall / 2300) * 0.35;
    this.aimAngle += (Math.max(-1.1, Math.min(1.1, want)) - this.aimAngle) * Math.min(1, dt * 8);

    // Сутки и свет на тарелке: свет плавно перетекает, когда луна садится, а солнце встаёт.
    this.cel = celestial(this.wall);
    const L = lightFrom(this.cel, this.shipX), k = Math.min(1, dt * 1.5);
    this.light = norm([0, 1, 2].map(i => this.light[i] + (L[i] - this.light[i]) * k) as V3);
  }

  // ---- отрисовка ----------------------------------------------------------------

  private draw() {
    const c = this.ctx;
    c.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    const sx = (Math.random() - .5) * this.shake, sy = (Math.random() - .5) * this.shake;
    c.save();
    c.translate(sx, sy);
    this.drawSky(c);
    for (const w of this.words) this.drawWord(c, w);
    this.drawGround(c);
    this.drawShip(c);
    for (const s of this.shots) this.drawShot(c, s);
    for (const p of this.parts) this.drawParticle(c, p);
    this.drawBubble(c);
    c.restore();
    if (this.flash > 0.02) {
      c.fillStyle = `rgba(239,111,108,${this.flash * 0.35})`;
      c.fillRect(0, 0, W, H);
    }
    this.drawBanner(c);
  }

  private drawSky(c: CanvasRenderingContext2D) {
    const { day, dusk, sun, moon } = this.cel;
    const g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, css(lerp(NIGHT.top, DAY.top, day)));
    g.addColorStop(0.65, css(lerp(lerp(NIGHT.mid, DAY.mid, day), DUSK_MID, dusk * 0.45)));
    g.addColorStop(1, css(lerp(lerp(NIGHT.low, DAY.low, day), DUSK_LOW, dusk * 0.6)));
    c.fillStyle = g;
    c.fillRect(-20, -20, W + 40, H + 40);
    // Звёзды гаснут с рассветом.
    if (day < 0.98) {
      for (const s of this.stars) {
        c.globalAlpha = (0.45 + 0.45 * Math.sin(this.wall / 700 + s.p)) * (1 - day);
        c.fillStyle = '#fff6d8';
        c.beginPath();
        c.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        c.fill();
      }
      c.globalAlpha = 1;
    }
    // Светило под горизонтом закроют холмы и земля, а совсем низко его и рисовать незачем.
    if (moon.y < GROUND + 40) this.drawMoon(c, moon);
    if (sun.y < GROUND + 40) this.drawSun(c, sun, dusk);
    this.drawClouds(c, day);
    // Дальние холмы.
    c.fillStyle = css(lerp(NIGHT.hills, DAY.hills, day));
    c.beginPath();
    c.moveTo(-20, GROUND);
    for (let x = -20; x <= W + 20; x += 40) c.lineTo(x, GROUND - 46 - 22 * Math.sin(x / 90) - 12 * Math.sin(x / 37));
    c.lineTo(W + 20, GROUND); c.closePath(); c.fill();
  }

  /** Мультяшная луна с кратерами и мягким ореолом. */
  private drawMoon(c: CanvasRenderingContext2D, m: Body) {
    const halo = c.createRadialGradient(m.x, m.y, 30, m.x, m.y, 90);
    halo.addColorStop(0, 'rgba(255,233,168,.22)');
    halo.addColorStop(1, 'rgba(255,233,168,0)');
    c.fillStyle = halo;
    c.beginPath(); c.arc(m.x, m.y, 90, 0, Math.PI * 2); c.fill();
    c.lineWidth = 3;
    c.strokeStyle = INK;
    c.fillStyle = '#ffe9a8';
    c.beginPath(); c.arc(m.x, m.y, 34, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = '#f2d27e';
    for (const [x, y, r] of [[-10, -8, 7], [12, 6, 5], [-4, 14, 4]]) { c.beginPath(); c.arc(m.x + x, m.y + y, r, 0, Math.PI * 2); c.fill(); }
  }

  /** Солнце: ореол, медленно вращающиеся лучи; у горизонта оно оранжевеет. */
  private drawSun(c: CanvasRenderingContext2D, s: Body, dusk: number) {
    const halo = c.createRadialGradient(s.x, s.y, 30, s.x, s.y, 130);
    halo.addColorStop(0, 'rgba(255,224,140,.5)');
    halo.addColorStop(1, 'rgba(255,224,140,0)');
    c.fillStyle = halo;
    c.beginPath(); c.arc(s.x, s.y, 130, 0, Math.PI * 2); c.fill();
    const col = mix('#ffd166', '#f4a259', dusk);
    c.save();
    c.translate(s.x, s.y);
    c.lineWidth = 2.5;
    c.lineJoin = 'round';
    c.strokeStyle = INK;
    c.fillStyle = col;
    c.rotate(this.wall / 9000);
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6, r = i % 2 ? 54 : 62;
      c.beginPath();
      c.moveTo(Math.cos(a - 0.12) * 42, Math.sin(a - 0.12) * 42);
      c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      c.lineTo(Math.cos(a + 0.12) * 42, Math.sin(a + 0.12) * 42);
      c.closePath(); c.fill(); c.stroke();
    }
    c.rotate(-this.wall / 9000);
    c.lineWidth = 3;
    c.beginPath(); c.arc(0, 0, 38, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = 'rgba(255,255,255,.45)';
    c.beginPath(); c.ellipse(-13, -13, 10, 7, -0.7, 0, Math.PI * 2); c.fill();
    c.restore();
  }

  /** Облака плывут слева направо; ночью они тёмные и почти сливаются с небом. */
  private drawClouds(c: CanvasRenderingContext2D, day: number) {
    const col = css(lerp(NIGHT.cloud, DAY.cloud, day));
    for (const cl of this.clouds) {
      const x = ((cl.x + (this.wall / 1000) * cl.v) % (W + 260)) - 130;
      // Сначала толстая обводка всех кругов, потом заливка поверх — остаётся общий контур.
      for (const pass of [0, 1]) {
        c.beginPath();
        for (const [dx, dy, r] of PUFFS) {
          c.moveTo(x + (dx + r) * cl.s, cl.y + dy * cl.s);
          c.arc(x + dx * cl.s, cl.y + dy * cl.s, r * cl.s, 0, Math.PI * 2);
        }
        if (pass) { c.fillStyle = col; c.fill(); } else { c.strokeStyle = INK; c.lineWidth = 6; c.stroke(); }
      }
    }
  }

  private drawGround(c: CanvasRenderingContext2D) {
    const day = this.cel.day;
    c.fillStyle = css(lerp(NIGHT.ground, DAY.ground, day));
    c.strokeStyle = INK;
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(-20, H + 20);
    c.lineTo(-20, GROUND + 4);
    for (let x = -20; x <= W + 20; x += 20) c.quadraticCurveTo(x + 10, GROUND - 4 + 3 * Math.sin(x), x + 20, GROUND + 2);
    c.lineTo(W + 20, H + 20);
    c.closePath();
    c.fill();
    c.stroke();
    c.strokeStyle = css(lerp(NIGHT.grass, DAY.grass, day));
    c.lineWidth = 2.5;
    for (let x = 30; x < W; x += 67) {
      c.beginPath(); c.moveTo(x, GROUND + 22); c.lineTo(x + 4, GROUND + 14); c.moveTo(x + 8, GROUND + 22); c.lineTo(x + 8, GROUND + 12); c.stroke();
    }
  }

  private drawWord(c: CanvasRenderingContext2D, w: Falling) {
    const sway = Math.sin(this.wall / 650 + w.phase) * 0.07;
    const danger = Math.max(0, ((w.y + w.h) / GROUND - 0.72) / 0.28);
    c.save();
    c.translate(w.x, w.y);
    c.rotate(sway);
    c.lineWidth = 3;
    c.strokeStyle = INK;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    // Парашют: стропы и купол в полоску.
    const r = Math.min(70, w.w * 0.52), cy = -48;
    c.lineWidth = 1.8;
    c.beginPath();
    c.moveTo(-w.w / 2 + 10, 4); c.lineTo(-r + 4, cy);
    c.moveTo(w.w / 2 - 10, 4); c.lineTo(r - 4, cy);
    c.moveTo(0, 2); c.lineTo(0, cy);
    c.stroke();
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(-r, cy);
    c.arc(0, cy, r, Math.PI, 0);
    for (let i = 4; i >= 0; i--) { const x0 = -r + (2 * r * i) / 5; c.quadraticCurveTo(x0 + r / 5, cy + 9, x0, cy); }
    c.closePath();
    c.fillStyle = w.color;
    c.fill();
    c.save();
    c.clip();
    c.fillStyle = 'rgba(255,255,255,.55)';
    for (let i = -2; i <= 2; i += 2) { c.beginPath(); c.moveTo(0, cy - r); c.lineTo((i - .5) * r / 2.5, cy + 6); c.lineTo((i + .5) * r / 2.5, cy + 6); c.closePath(); c.fill(); }
    c.restore();
    c.stroke();
    // Карточка-стикер.
    const pulse = danger > 0 ? 0.5 + 0.5 * Math.sin(this.wall / 90) : 0;
    c.fillStyle = PAPER;
    roundRect(c, -w.w / 2, 0, w.w, w.h, 14);
    c.fill();
    c.lineWidth = 3 + danger * 2 * pulse;
    c.strokeStyle = danger > 0 ? mix(INK, '#ef3b3b', danger * (0.4 + 0.6 * pulse)) : INK;
    c.stroke();
    if (w.targeted) {
      c.strokeStyle = '#ffd166';
      c.lineWidth = 2;
      c.setLineDash([6, 5]);
      roundRect(c, -w.w / 2 - 6, -6, w.w + 12, w.h + 12, 18);
      c.stroke();
      c.setLineDash([]);
    }
    let ty = 14;
    if (w.img) {
      if (w.img.complete && w.img.naturalWidth) c.drawImage(w.img, -42, 6, 84, 84);
      ty = 92;
    }
    c.fillStyle = INK;
    c.font = '600 22px Neucha, Caveat, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'top';
    w.lines.forEach((l, i) => c.fillText(l, 0, ty + i * 24));
    c.restore();
  }

  private drawShip(c: CanvasRenderingContext2D) {
    this.saucer.draw(c, this.pose());
  }

  /** Поза тарелки для отрисовки и для расчёта дула (при выстреле — между кадрами). */
  private pose(): SaucerPose {
    return {
      x: this.shipX,
      y: SHIP_Y + Math.sin(this.wall / 380) * 3,
      // Лёгкое покачивание даже на месте — тарелка «живая».
      roll: this.roll + Math.sin(this.wall / 1500) * 0.04,
      aim: this.aimAngle,
      recoil: this.recoil,
      busy: this.opt.isBusy(),
      t: this.wall,
      light: this.light,
      day: this.cel.day,
      ground: GROUND,
    };
  }

  private drawShot(c: CanvasRenderingContext2D, s: Shot) {
    s.trail.forEach((p, i) => {
      c.globalAlpha = (i + 1) / s.trail.length * 0.6;
      c.fillStyle = '#ffd166';
      c.beginPath(); c.arc(p.x, p.y, 3 + i * 0.6, 0, Math.PI * 2); c.fill();
    });
    c.globalAlpha = 1;
    c.fillStyle = '#fff3b0';
    c.strokeStyle = INK;
    c.lineWidth = 2.5;
    star(c, s.x, s.y, 11, 5, this.wall / 60);
    c.fill(); c.stroke();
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
      case 'dot': case 'drop':
        c.fillStyle = p.color;
        c.beginPath(); c.arc(0, 0, p.size * (0.5 + k * 0.5), 0, Math.PI * 2); c.fill();
        if (p.kind === 'dot') c.stroke();
        break;
      case 'star':
        c.fillStyle = p.color; star(c, 0, 0, p.size * 1.4, 5, 0); c.fill(); c.stroke();
        break;
      case 'shard':
        c.fillStyle = p.color; roundRect(c, -p.size / 2, -p.size / 3, p.size, p.size * 0.66, 4); c.fill(); c.stroke();
        break;
      case 'ring':
        c.globalAlpha = k;
        c.strokeStyle = p.color; c.lineWidth = 6 * k + 1;
        c.beginPath(); c.arc(0, 0, p.size * (1.15 - k * 0.7), 0, Math.PI * 2); c.stroke();
        break;
      case 'img':
        if (p.img?.complete) { const s = p.size * (0.6 + k * 0.4); c.drawImage(p.img, -s / 2, -s / 2, s, s); }
        break;
      case 'text': {
        const pop = Math.min(1, p.life / 120);
        c.scale(0.6 + pop * 0.4, 0.6 + pop * 0.4);
        c.font = `700 ${p.size}px Caveat, Neucha, sans-serif`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.lineWidth = 6;
        c.strokeStyle = INK;
        c.strokeText(p.text!, 0, 0);
        c.fillStyle = p.color;
        c.fillText(p.text!, 0, 0);
        break;
      }
    }
    c.restore();
  }

  private drawBubble(c: CanvasRenderingContext2D) {
    const b = this.bubble;
    if (!b || this.wall > b.until) return;
    const k = Math.min(1, (this.wall - b.born) / 120) * Math.min(1, (b.until - this.wall) / 250);
    const text = `«${b.text.length > 28 ? b.text.slice(0, 27) + '…' : b.text}»${b.ok ? '' : ' ?'}`;
    c.save();
    c.globalAlpha = k;
    c.font = '600 20px Neucha, Caveat, sans-serif';
    const tw = c.measureText(text).width + 26;
    const x = Math.max(tw / 2 + 8, Math.min(W - tw / 2 - 8, this.shipX + 70)), y = GROUND - 112;
    c.fillStyle = b.ok ? '#e3f5e9' : '#fff';
    c.strokeStyle = INK;
    c.lineWidth = 2.5;
    roundRect(c, x - tw / 2, y - 18, tw, 36, 16);
    c.fill(); c.stroke();
    c.beginPath(); c.moveTo(x - tw / 2 + 18, y + 17); c.lineTo(this.shipX + 18, GROUND - 60); c.lineTo(x - tw / 2 + 34, y + 17); c.fill(); c.stroke();
    c.fillStyle = b.ok ? '#2e7d4f' : '#5d5866';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x, y + 1);
    c.restore();
  }

  private drawBanner(c: CanvasRenderingContext2D) {
    const b = this.banner;
    if (!b || this.wall > b.until) return;
    const t = this.wall - b.born;
    const k = Math.min(1, t / 160) * Math.min(1, (b.until - this.wall) / 300);
    c.save();
    c.globalAlpha = k;
    c.translate(W / 2, H * 0.36);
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

// ---- помощники рисования -------------------------------------------------------

/**
 * Где сейчас луна и солнце и насколько светло. Они на одной дуге в противофазе:
 * луна встаёт слева, когда солнце садится справа, и наоборот.
 */
function celestial(wall: number): Celestial {
  const a = (((wall + DAY_START) % DAY_MS) / DAY_MS) * 2 * Math.PI; // угол луны: 0 — восход, π — закат
  const at = (ang: number): Body => ({ x: W / 2 - ARC_X * Math.cos(ang), y: HORIZON - ARC_Y * Math.sin(ang), e: Math.sin(ang) });
  const moon = at(a), sun = at(a - Math.PI);
  return {
    moon, sun,
    day: smooth(-0.12, 0.28, sun.e),
    // Сумерки — пока солнце у самого горизонта (и на закате, и на рассвете).
    dusk: Math.max(0, 1 - Math.abs(sun.e) / 0.3),
  };
}

/** Направление на то светило, что выше, — от тарелки, в координатах камеры. Свет всегда хоть немного сверху. */
function lightFrom(cel: Celestial, shipX: number): V3 {
  const b = cel.sun.e > cel.moon.e ? cel.sun : cel.moon;
  const v = norm([b.x - shipX, b.y - SHIP_Y, -260]);
  return norm([v[0], Math.min(v[1], -0.35), v[2]]);
}

function smooth(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function rgb(h: string): RGB { return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) as RGB; }
function lerp(a: RGB, b: RGB, t: number): RGB { return a.map((v, i) => v + (b[i] - v) * t) as RGB; }
function css(c: RGB): string { return `rgb(${c.map(Math.round).join(',')})`; }

function wrap(c: CanvasRenderingContext2D, text: string, max: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (cur && c.measureText(next).width > max) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}
