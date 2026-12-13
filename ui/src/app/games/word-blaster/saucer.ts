import { star } from '../shared/draw';
import { Face, V3, dot, len, linkEdges, mul, newell, scl, shade, sub3, xf } from '../shared/mesh3d';

// Летающая тарелка «Словобоя» — 3D-модель в том же «рисованном» стиле, что и корабль
// «Звёздного диктанта» (грани с плоским светом, чернила только по контуру, изломам
// и границам цветов), но своя. Сцена здесь — вид сбоку на землю, поэтому камера
// смотрит на тарелку спереди и чуть сверху: видны палуба, купол и пояс огней.
//
// Тарелка — тело вращения: голубой верх панелями, тёмный пояс с бегущими огнями,
// синее днище с двигателем. Под стеклянным куполом — кот-пилот: он нарисован 2D
// внутри купола и следит глазами за целью. За куполом — башня с пушкой: ствол
// поворачивается к цели в плоскости экрана и откатывается при выстреле.
// Свет падает оттуда, где сейчас солнце или луна, — тарелка живёт в той же сцене.

export interface Pt { x: number; y: number }

export interface SaucerPose {
  /** Куда на экране проецируется центр тарелки. */
  x: number; y: number;
  /** Крен при движении вбок, рад: «+» — правый край вниз. */
  roll: number;
  /** Угол ствола на экране, рад: 0 — вверх, «+» — вправо. */
  aim: number;
  /** Откат ствола после выстрела, 0..1. */
  recoil: number;
  /** Микрофон слышит голос — огни мигают все разом. */
  busy: boolean;
  /** Время для анимации, мс. */
  t: number;
  /** Направление на солнце или луну в координатах камеры (x вправо, y вниз, z от нас). */
  light: V3;
  /** Насколько сейчас день, 0..1: днём тень на земле резче, а свечение двигателя слабее. */
  day: number;
  /** y земли — для тени и пятна света под тарелкой. */
  ground: number;
}

const F = 1400;          // фокусное расстояние камеры сцены
const DEPTH = 1400;      // глубина тарелки: там единица модели ≈ пиксель
const S = 0.9;           // масштаб модели: обод ≈ 115 px, как у прежней плоской тарелки
const PITCH = 0.22;      // камера чуть сверху: видны палуба и купол, но и пояс с днищем не теряются
const N = 24;            // сегментов по окружности
const INK = '#2a2733';
const MAT: Record<string, string> = {
  top: '#7ec8e3', top2: '#a3d8ec', lip: '#fff6e3', band: '#35548f', under: '#4a78c2',
  deck: '#d3d1de', metal: '#c9c9d6', dark: '#6a6475', red: '#ef6f6c', hole: '#3b3646', glass: '#d6f1fa',
};
const CREASE = Math.cos((40 * Math.PI) / 180); // излом круче 40° обводим

// Профиль корпуса сверху вниз: [радиус, y] (y вниз — «+»). Первое кольцо — под куполом.
const HULL: number[][] = [
  [24, -20.5], [30, -19.5], [44, -14], [55, -7.5], [62, -2.5], [63.5, -0.5], [63.5, 6],
  [60, 8.5], [50, 14], [38, 19], [28, 22], [24, 24.5], [16, 25.5],
];
// Материал пояса между кольцами i и i+1. «Панели» верха чередуются по секторам — их
// стыки обводятся чернилами, и тарелка не читается гладким пластиковым блином.
const HULL_MAT = ['deck', 'panel', 'panel', 'panel', 'lip', 'band', 'lip', 'under', 'under', 'under', 'metal', 'metal'];
const DOME = { r: 24, h: 25, y: -20.5 };
const TURRET = { z: 30, r: 10, y0: -17, y1: -26 };
const PIVOT: V3 = [0, -27, 30];                // ось поворота ствола — на башне за куполом
// Ствол в своих координатах (ось вдоль −y от оси поворота): [y, радиус].
const BARREL: number[][] = [[3, 6], [-3, 6], [-6, 4.4], [-34, 4.2], [-35, 5.8], [-44, 5.8]];
const MUZZLE: V3 = [0, -44, 0];
const RECOIL = 9;                               // на сколько откатывается ствол при выстреле
const LIGHTS = 12;                              // огней на поясе
const LIGHT_Y = 2.75, LIGHT_R = 63.9;
const CAT: V3 = [0, -29, -2];                   // голова кота под куполом
const DOME_C: V3 = [0, -32, 0];                 // центр купола — для блика

interface Model { p: V3[]; grp: Uint8Array; faces: Face[] }

export class Saucer {
  private readonly m = model();
  private readonly w: V3[] = [];        // вершины в координатах камеры
  private readonly s: Pt[] = [];        // вершины на экране
  private readonly vis: Uint8Array;
  private readonly lit: number[] = [];
  private readonly dep: number[] = [];
  private R: number[] = rx(PITCH);      // поворот корпуса
  private RB: number[] = rx(PITCH);     // поворот ствола
  private T: V3 = [0, 0, DEPTH];
  private P: V3 = [0, 0, DEPTH];        // ось ствола в координатах камеры

  /** center — точка экрана, куда смотрит камера (центр сцены). */
  constructor(private readonly center: Pt) {
    this.vis = new Uint8Array(this.m.faces.length);
  }

  /** Дуло на экране — отсюда вылетает снаряд. */
  muzzle(pose: SaucerPose): Pt {
    this.frame(pose);
    return this.proj(this.barrel(scl(MUZZLE, S), pose));
  }

  draw(c: CanvasRenderingContext2D, pose: SaucerPose) {
    const m = this.m;
    this.frame(pose);
    m.p.forEach((p, i) => {
      this.w[i] = m.grp[i] ? this.barrel(p, pose) : xf(this.R, p, this.T);
      this.s[i] = this.proj(this.w[i]);
    });

    // Видимые грани (смотрят на камеру) — по деталям; внутри детали дальние первыми.
    const by: Record<string, number[]> = {};
    m.faces.forEach((f, i) => {
      const n = xf(m.grp[f.v[0]] ? this.RB : this.R, f.n);
      const ctr = f.v.reduce((a, v) => [a[0] + this.w[v][0], a[1] + this.w[v][1], a[2] + this.w[v][2]] as V3, [0, 0, 0] as V3);
      const cw = scl(ctr, 1 / f.v.length);
      this.vis[i] = dot(n, cw) < 0 ? 1 : 0;
      if (!this.vis[i]) return;
      this.lit[i] = dot(n, pose.light);
      this.dep[i] = len(cw);
      (by[f.part] ??= []).push(i);
    });
    const sorted = (part: string) => (by[part] ?? []).sort((a, b) => this.dep[b] - this.dep[a]);

    c.save();
    c.lineJoin = 'round';
    c.lineCap = 'round';
    this.underglow(c, pose);
    // Порядок деталей постоянный: башня и ствол всегда за куполом и над корпусом,
    // поэтому сортировать их между собой не нужно.
    for (const part of ['hull', 'turret', 'barrel']) {
      for (const i of sorted(part)) { this.fill(c, i); this.ink(c, m.faces[i]); }
      if (part === 'hull') this.lights(c, pose);
    }
    this.dome(c, sorted('dome'), pose);
    this.flash(c, pose);
    c.restore();
  }

  // ---- геометрия кадра ------------------------------------------------------------

  private frame(pose: SaucerPose) {
    // Крен — в плоскости тарелки до наклона камеры; ствол наводится уже на экране.
    this.R = mul(rx(PITCH), rz(pose.roll));
    this.RB = mul(rz(pose.aim), rx(PITCH));
    // Центр тарелки ставим так, чтобы он проецировался ровно в (pose.x, pose.y).
    this.T = [((pose.x - this.center.x) * DEPTH) / F, ((pose.y - this.center.y) * DEPTH) / F, DEPTH];
    this.P = xf(this.R, scl(PIVOT, S), this.T);
  }

  /** Точка ствола (в его координатах, уже в масштабе модели) → координаты камеры, с откатом. */
  private barrel(p: V3, pose: SaucerPose): V3 {
    return xf(this.RB, [p[0], p[1] + pose.recoil * RECOIL * S, p[2]], this.P);
  }

  private body(p: V3): V3 { return xf(this.R, scl(p, S), this.T); }

  private proj(w: V3): Pt {
    const k = F / w[2];
    return { x: this.center.x + w[0] * k, y: this.center.y + w[1] * k };
  }

  // ---- отрисовка -------------------------------------------------------------------

  private sub(c: CanvasRenderingContext2D, v: number[]) {
    c.moveTo(this.s[v[0]].x, this.s[v[0]].y);
    for (let k = 1; k < v.length; k++) c.lineTo(this.s[v[k]].x, this.s[v[k]].y);
    c.closePath();
  }

  private fill(c: CanvasRenderingContext2D, i: number) {
    const f = this.m.faces[i];
    c.beginPath();
    this.sub(c, f.v);
    const col = shade(MAT[f.mat], this.lit[i]);
    c.fillStyle = col;
    c.fill();
    // Обводка цветом заливки закрывает щели сглаживания между соседними гранями.
    c.strokeStyle = col;
    c.lineWidth = 1;
    c.stroke();
  }

  /** Чернила: контур (сосед отвёрнут или края нет) — толще, изломы и границы цветов — тоньше. */
  private ink(c: CanvasRenderingContext2D, f: Face) {
    for (const lvl of [2, 1]) {
      c.beginPath();
      let any = false;
      for (let k = 0; k < f.v.length; k++) {
        const nb = f.nb[k];
        const e = nb >= 0 && !this.vis[nb] ? 2 : f.ink[k];
        if (e !== lvl) continue;
        const a = this.s[f.v[k]], b = this.s[f.v[(k + 1) % f.v.length]];
        c.moveTo(a.x, a.y);
        c.lineTo(b.x, b.y);
        any = true;
      }
      if (any) {
        c.strokeStyle = INK;
        c.lineWidth = lvl === 2 ? 2.6 : 1.4;
        c.stroke();
      }
    }
  }

  /** Тень на земле и тёплое свечение двигателя под днищем (рисуются до корпуса — он их накрывает). */
  private underglow(c: CanvasRenderingContext2D, pose: SaucerPose) {
    const L = pose.light;
    // Тень уходит от источника света; низкое солнце отбрасывает её дальше вбок.
    const off = Math.max(-60, Math.min(60, (-L[0] / Math.max(0.3, -L[1])) * 26));
    c.fillStyle = `rgba(42,39,51,${(0.12 + 0.16 * pose.day).toFixed(3)})`;
    c.beginPath(); c.ellipse(pose.x + off, pose.ground + 6, 46, 7, 0, 0, Math.PI * 2); c.fill();

    const bw = this.body([0, 27, 0]), b = this.proj(bw), k = F / bw[2];
    const fl = 0.85 + 0.15 * Math.sin(pose.t / 70) + Math.random() * 0.05;
    const glow = 1 - 0.55 * pose.day;
    c.save();
    c.globalCompositeOperation = 'lighter';
    const g = c.createRadialGradient(b.x, b.y, 0, b.x, b.y, 34 * k * fl);
    g.addColorStop(0, `rgba(255,230,150,${(0.7 * glow).toFixed(3)})`);
    g.addColorStop(0.5, `rgba(255,209,102,${(0.25 * glow).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,209,102,0)');
    c.fillStyle = g;
    c.beginPath(); c.arc(b.x, b.y, 34 * k * fl, 0, Math.PI * 2); c.fill();
    // Пятно света на земле под двигателем.
    const spot = c.createRadialGradient(pose.x, pose.ground + 4, 0, pose.x, pose.ground + 4, 52);
    spot.addColorStop(0, `rgba(255,214,120,${(0.28 * glow * fl).toFixed(3)})`);
    spot.addColorStop(1, 'rgba(255,214,120,0)');
    c.fillStyle = spot;
    c.beginPath(); c.ellipse(pose.x, pose.ground + 4, 52, 9, 0, 0, Math.PI * 2); c.fill();
    c.restore();
  }

  /**
   * Огни на поясе: в покое бегут по кругу (каждый четвёртый), а когда микрофон
   * слышит голос — мигают все вразнобой, как у прежней тарелки.
   */
  private lights(c: CanvasRenderingContext2D, pose: SaucerPose) {
    const step = Math.floor(pose.t / 160);
    for (let i = 0; i < LIGHTS; i++) {
      const a = (2 * Math.PI * (i + 0.5)) / LIGHTS;
      const n = xf(this.R, [Math.cos(a), 0, Math.sin(a)]);
      const w = this.body([LIGHT_R * Math.cos(a), LIGHT_Y, LIGHT_R * Math.sin(a)]);
      const facing = -dot(n, scl(w, 1 / len(w)));
      if (facing < 0.08) continue;
      const p = this.proj(w), k = (F / w[2]) * S;
      const on = pose.busy ? Math.sin(pose.t / 90 + i * 1.7) > 0 : (i + step) % 4 === 0;
      const r = 3.3 * k;
      if (on) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 3.4);
        g.addColorStop(0, 'rgba(255,214,120,.75)');
        g.addColorStop(1, 'rgba(255,209,102,0)');
        c.fillStyle = g;
        c.beginPath(); c.arc(p.x, p.y, r * 3.4, 0, Math.PI * 2); c.fill();
        c.restore();
      }
      // К краям пояса огни сплющиваются — лежат на круглом боку.
      c.fillStyle = on ? '#ffd166' : '#2d5a9a';
      c.strokeStyle = INK;
      c.lineWidth = 1.4;
      c.beginPath(); c.ellipse(p.x, p.y, r * (0.35 + 0.65 * facing), r, 0, 0, Math.PI * 2); c.fill(); c.stroke();
    }
  }

  /** Купол: стекло, за ним кот-пилот, поверх — дымка и блик со стороны солнца или луны. */
  private dome(c: CanvasRenderingContext2D, faces: number[], pose: SaucerPose) {
    for (const i of faces) this.fill(c, i);
    c.save();
    c.beginPath();
    for (const i of faces) this.sub(c, this.m.faces[i].v);
    c.clip();
    this.cat(c, pose);
    c.beginPath();
    for (const i of faces) this.sub(c, this.m.faces[i].v);
    c.fillStyle = 'rgba(214,241,250,.28)';
    c.fill();
    const w = this.body(DOME_C), p = this.proj(w), k = (F / w[2]) * S;
    const la = Math.atan2(pose.light[1], pose.light[0]);
    c.strokeStyle = 'rgba(255,255,255,.85)';
    c.lineWidth = 2.8;
    c.beginPath(); c.ellipse(p.x, p.y, 19 * k, 18 * k, 0, la - 0.6, la + 0.35); c.stroke();
    c.lineWidth = 1.8;
    c.beginPath(); c.ellipse(p.x, p.y, 14 * k, 13 * k, 0, la - 0.35, la + 0.05); c.stroke();
    c.restore();
    for (const i of faces) this.ink(c, this.m.faces[i]);
  }

  /** Кот-пилот смотрит на нас, а зрачками — туда, куда наведён ствол. */
  private cat(c: CanvasRenderingContext2D, pose: SaucerPose) {
    const w = this.body(CAT), p = this.proj(w), k = (F / w[2]) * S;
    c.save();
    c.translate(p.x, p.y);
    c.rotate(pose.roll * 0.6); // голова кренится вместе с тарелкой
    c.scale(k, k);
    c.strokeStyle = INK;
    c.lineWidth = 2 / k;
    // Красный шарф-воротник (низ прячется за краем купола), уши, голова.
    c.fillStyle = '#ef6f6c';
    c.beginPath(); c.ellipse(0, 11, 12, 5, 0, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = '#f4a259';
    for (const sx of [-1, 1]) {
      c.beginPath(); c.moveTo(sx * 9, -5); c.lineTo(sx * 11, -17); c.lineTo(sx * 2, -10); c.closePath(); c.fill(); c.stroke();
    }
    c.beginPath(); c.arc(0, -2, 10.5, 0, Math.PI * 2); c.fill(); c.stroke();
    c.strokeStyle = '#d9843c';
    c.lineWidth = 1.6 / k;
    c.beginPath();
    c.moveTo(-3, -11.5); c.lineTo(-2.4, -8.5);
    c.moveTo(3, -11.5); c.lineTo(2.4, -8.5);
    c.moveTo(0, -12.4); c.lineTo(0, -9.4);
    c.stroke();
    // Глаза: моргает изредка, зрачки следят за целью.
    const blink = Math.sin(pose.t / 1700) > 0.97;
    const lx = Math.sin(pose.aim) * 1.1, ly = -Math.cos(pose.aim) * 0.9;
    c.strokeStyle = INK;
    for (const ex of [-4.2, 4.2]) {
      if (blink) {
        c.lineWidth = 1.8 / k;
        c.beginPath(); c.moveTo(ex - 2.4, -3); c.lineTo(ex + 2.4, -3); c.stroke();
        continue;
      }
      c.fillStyle = '#fffaf0';
      c.lineWidth = 1.2 / k;
      c.beginPath(); c.arc(ex, -3, 2.9, 0, Math.PI * 2); c.fill(); c.stroke();
      c.fillStyle = INK;
      c.beginPath(); c.arc(ex + lx, -3 + ly, 1.6, 0, Math.PI * 2); c.fill();
    }
    // Нос, рот «w» и усы.
    c.fillStyle = '#ef6f6c';
    c.beginPath(); c.moveTo(-1.4, 1.2); c.lineTo(1.4, 1.2); c.lineTo(0, 2.8); c.closePath(); c.fill();
    c.lineWidth = 1.1 / k;
    c.beginPath();
    c.moveTo(-2.6, 3.6); c.quadraticCurveTo(-1.3, 5, 0, 3.4); c.quadraticCurveTo(1.3, 5, 2.6, 3.6);
    for (const sx of [-1, 1]) {
      c.moveTo(sx * 5, 1.6); c.lineTo(sx * 11.5, 0.4);
      c.moveTo(sx * 5, 3); c.lineTo(sx * 11.5, 3.6);
    }
    c.stroke();
    c.restore();
  }

  /** Вспышка у дула при выстреле. */
  private flash(c: CanvasRenderingContext2D, pose: SaucerPose) {
    const fl = pose.recoil;
    if (fl < 0.15) return;
    const p = this.proj(this.barrel(scl(MUZZLE, S), pose));
    c.save();
    c.globalCompositeOperation = 'lighter';
    const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, 26 * fl);
    g.addColorStop(0, 'rgba(255,230,150,.85)');
    g.addColorStop(1, 'rgba(255,209,102,0)');
    c.fillStyle = g;
    c.beginPath(); c.arc(p.x, p.y, 26 * fl, 0, Math.PI * 2); c.fill();
    c.restore();
    c.fillStyle = '#fff3b0';
    c.strokeStyle = INK;
    c.lineWidth = 1.6;
    star(c, p.x, p.y, 4 + 10 * fl, 5, pose.t / 60);
    c.fill();
    c.stroke();
  }
}

// ---- построение модели ---------------------------------------------------------------
// Строим один раз на всё приложение: геометрия не меняется, меняется только поза.

let cached: Model | null = null;
function model(): Model { return (cached ??= build()); }

interface RawFace { v: number[]; mat: string; inside: V3; part: string }

class Builder {
  readonly p: V3[] = [];
  readonly grp: number[] = [];
  readonly raw: RawFace[] = [];
  /** К какой детали и группе (0 — корпус, 1 — ствол со своим поворотом) относятся следующие вершины и грани. */
  part = 'hull';
  group = 0;

  pt(x: number, y: number, z: number) { this.p.push([x, y, z]); this.grp.push(this.group); return this.p.length - 1; }
  /** inside — точка внутри детали: по ней нормаль разворачиваем наружу. */
  face(v: number[], mat: string, inside: V3) { this.raw.push({ v, mat, inside, part: this.part }); }

  /** Горизонтальное кольцо вокруг вертикальной оси (cx, cz) на высоте y. */
  ring(cx: number, cz: number, y: number, r: number, n = N): number[] {
    return Array.from({ length: n }, (_, j) => {
      const a = (2 * Math.PI * j) / n;
      return this.pt(cx + r * Math.cos(a), y, cz + r * Math.sin(a));
    });
  }

  /** Тело вращения: соседние кольца профиля [r, y] соединяем четырёхугольниками. */
  lathe(cx: number, cz: number, prof: number[][], mat: (i: number, j: number) => string, n = N): number[][] {
    const rings = prof.map(([r, y]) => this.ring(cx, cz, y, r, n));
    for (let i = 0; i + 1 < rings.length; i++) {
      const a = rings[i], b = rings[i + 1];
      const inside: V3 = [cx, (prof[i][1] + prof[i + 1][1]) / 2, cz];
      for (let j = 0; j < n; j++) {
        const k = (j + 1) % n;
        this.face([a[j], a[k], b[k], b[j]], mat(i, j), inside);
      }
    }
    return rings;
  }
}

function build(): Model {
  const b = new Builder();

  // Корпус: палуба под куполом закрыта крышкой, днище — тоже.
  const hull = b.lathe(0, 0, HULL, (i, j) => {
    const m = HULL_MAT[i];
    return m === 'panel' ? (Math.floor(j / 3) % 2 ? 'top2' : 'top') : m;
  });
  b.face([...hull[0]], 'deck', [0, -10, 0]);
  b.face([...hull[hull.length - 1]], 'dark', [0, 10, 0]);

  // Купол: кольца по «широте» и верхушка.
  b.part = 'dome';
  const lat = [0, 18, 36, 54, 72].map(d => (d * Math.PI) / 180);
  const dome = b.lathe(0, 0, lat.map(e => [DOME.r * Math.cos(e), DOME.y - DOME.h * Math.sin(e)]), () => 'glass');
  const apex = b.pt(0, DOME.y - DOME.h, 0), last = dome[dome.length - 1];
  for (let j = 0; j < N; j++) b.face([last[j], last[(j + 1) % N], apex], 'glass', [0, DOME.y - DOME.h / 2, 0]);

  // Башня за куполом: красный цилиндр с крышкой.
  b.part = 'turret';
  const tur = b.lathe(0, TURRET.z, [[TURRET.r, TURRET.y0], [TURRET.r, TURRET.y1]], () => 'red', 16);
  b.face([...tur[1]], 'red', [0, TURRET.y0, TURRET.z]);

  // Ствол — своя группа: его вершины поворачиваются вокруг оси на башне.
  b.part = 'barrel';
  b.group = 1;
  const bm = ['dark', 'metal', 'metal', 'red', 'red'];
  const bar = b.lathe(0, 0, BARREL.map(([y, r]) => [r, y]), i => bm[i], 12);
  b.face([...bar[0]], 'dark', [0, -10, 0]);
  b.face([...bar[bar.length - 1]], 'hole', [0, -30, 0]);

  return finish(b);
}

function finish(b: Builder): Model {
  const p = b.p.map(v => scl(v, S));
  const faces: Face[] = [];
  for (const r of b.raw) {
    const pts = r.v.map(i => p[i]);
    const c = pts.reduce((s, q) => [s[0] + q[0] / pts.length, s[1] + q[1] / pts.length, s[2] + q[2] / pts.length] as V3, [0, 0, 0] as V3);
    let n = newell(pts);
    if (!n) continue; // вырожденная грань
    let v = r.v;
    if (dot(n, sub3(c, scl(r.inside, S))) < 0) { v = [...v].reverse(); n = scl(n, -1); }
    faces.push({ v, mat: r.mat, part: r.part, n, c, nb: [], ink: [] });
  }
  linkEdges(faces, new Set(), CREASE);
  return { p, grp: Uint8Array.from(b.grp), faces };
}

// ---- повороты (построчно, y вниз) -------------------------------------------------------

/** Наклон к камере вокруг оси x: верх уходит от нас, становится видна палуба. */
function rx(a: number): number[] {
  const c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
/** Поворот в плоскости экрана: «+» — по часовой стрелке (верх вправо). */
function rz(a: number): number[] {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}
