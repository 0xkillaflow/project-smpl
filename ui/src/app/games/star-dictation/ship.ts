import { mix, star } from '../shared/draw';

// Корабль «Звёздного диктанта» — маленькая 3D-модель, нарисованная без WebGL.
//
// Зачем 3D: слова и звёзды летят на нас из точки схода, а плоский корабль «носом
// вверх» читался как вид сверху и спорил с этой перспективой. Теперь камера висит
// сзади-сверху, как в «погоне»: нос уходит в глубину к той же точке схода (VP),
// к нам повёрнуты сопла, а при манёврах корабль честно кренится и поворачивается,
// показывая борта. Центр проекции — та же VP, поэтому продольные линии корпуса
// сходятся туда же, куда уходят звёзды.
//
// Как рисуем: вершины → поворот (крен, рысканье) → перспектива. Грани — «алгоритмом
// художника» (дальние сначала) с простым светом, а чернилами обводим только контур,
// изломы и границы цветов: так модель выглядит нарисованной от руки, как и всё
// остальное в игре, а не как сетка из треугольников.
//
// Порядок — по деталям, а не по отдельным граням: корни крыльев спрятаны внутри
// корпуса и гондол, и при крене с поворотом ближняя грань крыла по глубине грани
// «обгоняла» дальний борт корпуса и съедала его вместе с контуром. Поэтому крылья
// (сверху они ничего не заслоняют) рисуем первыми, остальные детали — целиком, от
// дальней к ближней, а внутри корпуса порядок задан: обшивка → фонарь → кили.

type V3 = [number, number, number];
export interface Pt { x: number; y: number }

export interface ShipPose {
  /** Куда на экране проецируется центр корабля. */
  x: number; y: number;
  /** Крен, рад: «+» — правое крыло вниз. */
  roll: number;
  /** Рысканье, рад: «+» — нос вправо. */
  yaw: number;
  /** Время для анимации, мс. */
  t: number;
  /** Сила выхлопа: ~0.15 в меню, ~1 и больше в полёте. */
  thrust: number;
  /** Вспышки у левой и правой пушки, 0..1. */
  flash: readonly number[];
}

const F = 1500;       // фокусное расстояние камеры
const DEPTH = 1500;   // глубина центра корабля: там единица модели ≈ пиксель
const S = 0.82;       // масштаб модели: размах крыльев ≈ 175 px, как у прежнего корабля
const INK = '#2a2733';
// Материалы — палитра игры. Граница между разными материалами обводится чернилами
// (полосы, рамка фонаря), поэтому у трёх секций стекла — разные имена.
const MAT: Record<string, string> = {
  hull: '#fff6e3', red: '#ef6f6c', wing: '#7ec8e3', flap: '#5fb0d3', metal: '#d3d1de',
  dark: '#6a6475', hole: '#3b3646', yellow: '#ffd166', glow: '#ffd166',
  glassR: '#bfe6f5', glassM: '#bfe6f5', glassF: '#bfe6f5',
};
const LIGHT = norm([-0.45, -0.8, -0.4]);       // свет слева-сверху и чуть со стороны камеры
const CREASE = Math.cos((40 * Math.PI) / 180); // излом круче 40° обводим
// Детали, которые сортируются целиком, и их центры (для глубины). Корпус несёт на себе
// фонарь ('glass') и кили ('fin'); крылья ('wing') рисуются раньше всех.
const PARTS: [string, V3][] = [
  ['hull', [0, 0, 0]], ['nac0', [-52, 4, -20]], ['nac1', [52, 4, -20]], ['gun0', [-84, -7.5, -7]], ['gun1', [84, -7.5, -7]],
  ['pod0', [-106, -4, -44]], ['pod1', [106, -4, -44]],
];

// Профиль корпуса: z (вперёд), полуширина, высота вверх и вниз от оси, сдвиг оси по y (вниз).
const BODY: number[][] = [
  [-76, 17, 13, 12, 0],
  [-68, 21, 15.5, 13.5, 0],
  [-50, 25.5, 18, 15.5, 0],
  [-26, 27, 19, 16, 0],
  [-12, 27, 19, 16, 0],    // здесь начинается фонарь: кольцо отделяет грани «под стеклом»
  [-2, 26.5, 18.5, 15.5, 0],
  [22, 24.5, 17, 14.5, 0.5],
  [44, 20, 14, 12, 1],
  [64, 14, 10, 9, 1.5],
  [78, 9, 6.5, 6, 2],
  [90, 4, 3, 3, 2],
];
const BODY_SQ = 2.3;   // сечение — чуть «квадратный» суперэллипс: мультяшный, а не трубка
const NOSE: V3 = [0, 2, 98];
// Фонарь: z, полуширина, высота над корпусом.
const CANOPY: number[][] = [[-12, 3, 1.5], [-2, 10, 8], [12, 12.5, 14], [26, 12.5, 15], [40, 10.5, 11], [52, 7, 5.5], [60, 2.5, 1.5]];
const GUN_X = 84, GUN_Y = -7.5, GUN_TIP = 36;
// Сопла: центр среза и радиус — для свечения и факела.
const NOZZLES: number[][] = [[0, 0, -86, 10], [-52, 4, -71, 8], [52, 4, -71, 8]];

interface Face {
  v: number[];
  mat: string;
  part: string;   // деталь — см. PARTS
  n: V3;          // наружная нормаль в координатах модели
  c: V3;          // центр грани
  nb: number[];   // сосед по ребру v[k]→v[k+1]; -1 — открытый край
  ink: number[];  // 0 — не обводить, 1 — излом/граница материалов, 2 — открытый край
}

interface Model { p: V3[]; faces: Face[]; canopy: number[][]; pilot: V3 }

export class Ship {
  private readonly m = model();
  private readonly s: Pt[] = [];
  private readonly vis: Uint8Array;
  private readonly lit: number[] = [];
  private readonly dep: number[] = [];
  private R: number[] = rot(0, 0);
  private T: V3 = [0, 0, DEPTH];

  constructor(private readonly vp: Pt) {
    this.vis = new Uint8Array(this.m.faces.length);
  }

  /** Дуло левой (0) или правой (1) пушки на экране — отсюда вылетают буквы. */
  muzzle(side: number, pose: ShipPose): Pt { return this.at(pose, [side ? GUN_X : -GUN_X, GUN_Y, GUN_TIP]); }
  /** Кончик носа — отсюда тянется луч прицела. */
  nose(pose: ShipPose): Pt { return this.at(pose, NOSE); }

  draw(c: CanvasRenderingContext2D, pose: ShipPose) {
    const m = this.m;
    this.pose(pose);
    m.p.forEach((p, i) => { this.s[i] = this.proj(xf(this.R, p, this.T)); });

    // Видимые грани (смотрят на камеру) — по деталям; внутри детали дальние первыми.
    const by: Record<string, number[]> = {};
    m.faces.forEach((f, i) => {
      const n = xf(this.R, f.n), cw = xf(this.R, f.c, this.T);
      this.vis[i] = dot(n, cw) < 0 ? 1 : 0;
      if (!this.vis[i]) return;
      this.lit[i] = dot(n, LIGHT);
      this.dep[i] = Math.hypot(cw[0], cw[1], cw[2]);
      (by[f.part] ??= []).push(i);
    });
    const sorted = (part: string) => (by[part] ?? []).sort((a, b) => this.dep[b] - this.dep[a]);
    const parts = PARTS.map(([name, ctr]) => ({ name, d: len(xf(this.R, scl(ctr, S), this.T)) })).sort((a, b) => b.d - a.d);

    c.save();
    c.lineJoin = 'round';
    c.lineCap = 'round';
    for (const i of sorted('wing')) this.face(c, i, pose);
    for (const { name } of parts) {
      for (const i of sorted(name)) this.face(c, i, pose);
      if (name !== 'hull') continue;
      if (by['glass']) this.cockpit(c, sorted('glass'), pose);
      for (const i of sorted('fin')) this.face(c, i, pose);
    }
    this.exhaust(c, pose);
    this.navLights(c, pose);
    this.flashes(c, pose);
    c.restore();
  }

  // ---- геометрия кадра ------------------------------------------------------------

  private pose(pose: ShipPose) {
    this.R = rot(pose.roll, pose.yaw);
    // Центр корабля ставим так, чтобы он проецировался ровно в (pose.x, pose.y).
    this.T = [((pose.x - this.vp.x) * DEPTH) / F, ((pose.y - this.vp.y) * DEPTH) / F, DEPTH];
  }

  private at(pose: ShipPose, p: V3): Pt {
    this.pose(pose);
    return this.proj(xf(this.R, scl(p, S), this.T));
  }

  private proj(w: V3): Pt {
    const k = F / w[2];
    return { x: this.vp.x + w[0] * k, y: this.vp.y + w[1] * k };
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

  private face(c: CanvasRenderingContext2D, i: number, pose: ShipPose) {
    const f = this.m.faces[i];
    if (f.mat === 'glow') {
      // Срез сопла светится: белое ядро → жёлтый → оранжевый край, чуть «дышит».
      let cx = 0, cy = 0, r = 0;
      for (const v of f.v) { cx += this.s[v].x; cy += this.s[v].y; }
      cx /= f.v.length; cy /= f.v.length;
      for (const v of f.v) r = Math.max(r, Math.hypot(this.s[v].x - cx, this.s[v].y - cy));
      const fl = 0.85 + 0.15 * Math.sin(pose.t / 45 + cx);
      const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.45 * fl, '#fff3b0');
      g.addColorStop(0.8, '#ffd166');
      g.addColorStop(1, '#f4a259');
      c.beginPath();
      this.sub(c, f.v);
      c.fillStyle = g;
      c.fill();
    } else {
      this.fill(c, i);
    }
    this.ink(c, f);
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
        c.lineWidth = lvl === 2 ? 2.4 : 1.4;
        c.stroke();
      }
    }
  }

  /** Фонарь кабины: стекло, за ним кот-пилот (со спины), поверх — дымка и блик. */
  private cockpit(c: CanvasRenderingContext2D, faces: number[], pose: ShipPose) {
    for (const i of faces) this.fill(c, i);
    c.save();
    c.beginPath();
    for (const i of faces) this.sub(c, this.m.faces[i].v);
    c.clip();
    this.pilot(c, pose);
    c.beginPath();
    for (const i of faces) this.sub(c, this.m.faces[i].v);
    c.fillStyle = 'rgba(191,230,245,.25)';
    c.fill();
    // Блик вдоль левого-верхнего ребра фонаря — свет оттуда же, откуда на корпусе.
    c.strokeStyle = 'rgba(255,255,255,.8)';
    c.lineWidth = 2.6;
    c.beginPath();
    this.m.canopy.slice(1, 5).forEach((ring, k) => {
      const p = this.s[ring[2]];
      if (k) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y);
    });
    c.stroke();
    c.lineWidth = 1.8;
    c.beginPath();
    this.m.canopy.slice(1, 3).forEach((ring, k) => {
      const p = this.s[ring[3]];
      if (k) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y);
    });
    c.stroke();
    c.restore();
    for (const i of faces) this.ink(c, this.m.faces[i]);
  }

  private pilot(c: CanvasRenderingContext2D, pose: ShipPose) {
    const w = xf(this.R, this.m.pilot, this.T);
    const p = this.proj(w), k = (F / w[2]) * S;
    c.save();
    c.translate(p.x, p.y);
    c.rotate(pose.roll * 0.8); // голова кренится вместе с кораблём
    c.scale(k, k);
    c.strokeStyle = INK;
    c.lineWidth = 1.8 / k;
    // Красный шарф-воротник, уши и рыжий затылок с полосками.
    c.fillStyle = '#ef6f6c';
    c.beginPath(); c.ellipse(0, 6.5, 8, 3.2, 0, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = '#f4a259';
    for (const sx of [-1, 1]) {
      c.beginPath(); c.moveTo(sx * 5.6, -2.6); c.lineTo(sx * 6.6, -11); c.lineTo(sx * 1.4, -5.6); c.closePath(); c.fill(); c.stroke();
    }
    c.beginPath(); c.arc(0, 0, 6.6, 0, Math.PI * 2); c.fill(); c.stroke();
    c.strokeStyle = '#d9843c';
    c.lineWidth = 1.6 / k;
    c.beginPath();
    c.moveTo(-2.6, -5.4); c.lineTo(-2, -1.8);
    c.moveTo(2.6, -5.4); c.lineTo(2, -1.8);
    c.moveTo(0, -6.2); c.lineTo(0, -3);
    c.stroke();
    c.restore();
  }

  /** Ореол сопел и короткий факел: он бьёт к камере, поэтому на экране расходится от точки схода. */
  private exhaust(c: CanvasRenderingContext2D, pose: ShipPose) {
    const thrust = Math.min(1.5, pose.thrust);
    c.save();
    c.globalCompositeOperation = 'lighter';
    NOZZLES.forEach(([x, y, z, r], i) => {
      const w = xf(this.R, scl([x, y, z], S), this.T);
      const p = this.proj(w), rad = (r * S * F) / w[2];
      const fl = 0.82 + 0.18 * Math.sin(pose.t / 37 + i * 2.1) + Math.random() * 0.06;
      const halo = rad * (1.7 + 0.9 * thrust) * fl;
      const g = c.createRadialGradient(p.x, p.y, rad * 0.3, p.x, p.y, halo);
      g.addColorStop(0, 'rgba(255,214,120,.5)');
      g.addColorStop(0.5, 'rgba(244,162,89,.2)');
      g.addColorStop(1, 'rgba(239,111,108,0)');
      c.fillStyle = g;
      c.beginPath(); c.arc(p.x, p.y, halo, 0, Math.PI * 2); c.fill();
      const tip = this.proj(xf(this.R, scl([x, y, z - (16 + 30 * thrust) * fl], S), this.T));
      for (let q = 1; q <= 6; q++) {
        const u = q / 6;
        c.fillStyle = `rgba(255,${Math.round(220 - 90 * u)},${Math.round(140 - 80 * u)},${(0.3 * (1 - u)).toFixed(3)})`;
        c.beginPath();
        c.arc(p.x + (tip.x - p.x) * u, p.y + (tip.y - p.y) * u, rad * (0.95 - 0.55 * u), 0, Math.PI * 2);
        c.fill();
      }
    });
    c.restore();
  }

  /** Бортовые огни на законцовках: красный слева, зелёный справа, мягко мигают. */
  private navLights(c: CanvasRenderingContext2D, pose: ShipPose) {
    for (const sx of [-1, 1]) {
      const p = this.proj(xf(this.R, scl([sx * 106, -4, -58], S), this.T));
      const on = 0.5 + 0.5 * Math.sin(pose.t / 260 + (sx > 0 ? Math.PI : 0));
      const rgb = sx < 0 ? '255,110,100' : '130,230,140';
      c.save();
      c.globalCompositeOperation = 'lighter';
      const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, 4 + 9 * on);
      g.addColorStop(0, `rgba(${rgb},${(0.35 + 0.5 * on).toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = g;
      c.beginPath(); c.arc(p.x, p.y, 4 + 9 * on, 0, Math.PI * 2); c.fill();
      c.restore();
      c.fillStyle = `rgb(${rgb})`;
      c.strokeStyle = INK;
      c.lineWidth = 1.2;
      c.beginPath(); c.arc(p.x, p.y, 2.2, 0, Math.PI * 2); c.fill(); c.stroke();
    }
  }

  /** Вспышка у дула при выстреле — видно, из какой пушки ушла буква. */
  private flashes(c: CanvasRenderingContext2D, pose: ShipPose) {
    for (let side = 0; side < 2; side++) {
      const fl = pose.flash[side] ?? 0;
      if (fl < 0.05) continue;
      const p = this.proj(xf(this.R, scl([side ? GUN_X : -GUN_X, GUN_Y, GUN_TIP], S), this.T));
      c.save();
      c.globalCompositeOperation = 'lighter';
      const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, 18 * fl);
      g.addColorStop(0, 'rgba(255,230,150,.8)');
      g.addColorStop(1, 'rgba(255,209,102,0)');
      c.fillStyle = g;
      c.beginPath(); c.arc(p.x, p.y, 18 * fl, 0, Math.PI * 2); c.fill();
      c.restore();
      c.fillStyle = '#fff3b0';
      c.strokeStyle = INK;
      c.lineWidth = 1.5;
      star(c, p.x, p.y, 3 + 8 * fl, 5, pose.t / 60);
      c.fill();
      c.stroke();
    }
  }
}

// ---- построение модели ---------------------------------------------------------------
// Строим один раз на всё приложение: геометрия не меняется, меняется только поза.

let cached: Model | null = null;
function model(): Model { return (cached ??= build()); }

interface RawFace { v: number[]; mat: string; inside: V3; part: string }

class Builder {
  readonly p: V3[] = [];
  readonly raw: RawFace[] = [];
  readonly soft = new Set<string>();
  /** К какой детали относятся следующие грани. */
  part = 'hull';

  pt(x: number, y: number, z: number) { this.p.push([x, y, z]); return this.p.length - 1; }
  /** inside — точка внутри детали: по ней нормаль разворачиваем наружу. */
  face(v: number[], mat: string, inside: V3) { this.raw.push({ v, mat, inside, part: this.part }); }
  /** Ребро, спрятанное внутри другой детали (корень крыла в корпусе): не обводим. */
  hide(a: number, b: number) { this.soft.add(ek(a, b)); }

  /**
   * Кольцо сечения — суперэллипс. Вершины сдвинуты на полшага, чтобы по центру сверху
   * оказалась грань, а не ребро: из неё выходит «гоночная» полоса вдоль хребта.
   */
  ring(cx: number, cy: number, z: number, hw: number, ht: number, hb: number, n: number, sq = 2): number[] {
    const out: number[] = [];
    for (let j = 0; j < n; j++) {
      const t = -Math.PI / 2 + (2 * Math.PI * (j - 0.5)) / n;
      const s = Math.sin(t);
      out.push(this.pt(cx + hw * sp(Math.cos(t), sq), cy + (s < 0 ? ht : hb) * sp(s, sq), z));
    }
    return out;
  }

  /** Соединить соседние кольца четырёхугольниками. axis — центры колец (для ориентации граней). */
  loft(rings: number[][], axis: V3[], mat: (i: number, j: number) => string, closed = true) {
    for (let i = 0; i + 1 < rings.length; i++) {
      const a = rings[i], b = rings[i + 1], n = a.length;
      const inside = mid3(axis[i], axis[i + 1]);
      for (let j = 0; j < (closed ? n : n - 1); j++) {
        const k = (j + 1) % n;
        this.face([a[j], a[k], b[k], b[j]], mat(i, j), inside);
      }
    }
  }

  /**
   * Цилиндр вдоль z из колец [z, r]; торцы — первым и последним материалом из caps.
   * lip: последнее кольцо — внутренняя кромка раструба (идёт обратно внутрь). Её грани
   * смотрят назад и к оси, поэтому «внутреннюю» точку для них берём глубоко в цилиндре,
   * иначе проверка по оси развернула бы их наружу и кромка исчезла бы.
   */
  tube(cx: number, cy: number, prof: number[][], n: number, mats: string[], caps: [string, string], lip = false) {
    const rings = prof.map(([z, r]) => this.ring(cx, cy, z, r, r, r, n));
    const axis = prof.map(([z]) => [cx, cy, z] as V3);
    if (lip) axis[axis.length - 1] = [cx, cy, (prof[0][0] + prof[prof.length - 1][0]) / 2];
    this.loft(rings, axis, i => mats[i], true);
    const z0 = prof[0][0], z1 = prof[prof.length - 1][0], dz = z1 > z0 ? 4 : -4;
    this.face([...rings[0]], caps[0], [cx, cy, z0 + dz]);
    this.face([...rings[rings.length - 1]], caps[1], [cx, cy, z1 - dz]);
    return rings;
  }

  /**
   * Тонкая пластина (крыло, киль). a — корень спереди, b — конец спереди, c — конец сзади,
   * d — корень сзади (средняя поверхность). Корень (и конец, если tip=null) спрятаны внутри
   * другой детали — торцы там не строим и не обводим. Сетка nu×nv — чтобы грани были
   * небольшими и честно сортировались между собой.
   */
  slab(o: { a: V3; b: V3; c: V3; d: V3; t0: number; t1: number; nu: number; nv: number; mat: (iu: number, iv: number) => string; tip: string | null }) {
    const { a, b, c, d, nu, nv } = o;
    const at = (u: number, v: number): V3 => [0, 1, 2].map(k => (1 - u) * (1 - v) * a[k] + u * (1 - v) * b[k] + u * v * c[k] + (1 - u) * v * d[k]) as V3;
    const nrm = norm(cross(sub3(b, a), sub3(d, a)));
    const top: number[][] = [], bot: number[][] = [];
    for (let iu = 0; iu <= nu; iu++) {
      const u = iu / nu, h = (o.t0 + (o.t1 - o.t0) * u) / 2;
      top.push([]);
      bot.push([]);
      for (let iv = 0; iv <= nv; iv++) {
        const m = at(u, iv / nv);
        top[iu].push(this.pt(m[0] - nrm[0] * h, m[1] - nrm[1] * h, m[2] - nrm[2] * h));
        bot[iu].push(this.pt(m[0] + nrm[0] * h, m[1] + nrm[1] * h, m[2] + nrm[2] * h));
      }
    }
    for (let iu = 0; iu < nu; iu++) {
      const uc = (iu + 0.5) / nu;
      for (let iv = 0; iv < nv; iv++) {
        const ins = at(uc, (iv + 0.5) / nv), m = o.mat(iu, iv);
        this.face([top[iu][iv], top[iu + 1][iv], top[iu + 1][iv + 1], top[iu][iv + 1]], m, ins);
        this.face([bot[iu][iv], bot[iu + 1][iv], bot[iu + 1][iv + 1], bot[iu][iv + 1]], m, ins);
      }
      const ins = at(uc, 0.5);
      this.face([top[iu][0], top[iu + 1][0], bot[iu + 1][0], bot[iu][0]], o.mat(iu, 0), ins);
      this.face([top[iu][nv], top[iu + 1][nv], bot[iu + 1][nv], bot[iu][nv]], o.mat(iu, nv - 1), ins);
    }
    const hideEnd = (iu: number) => {
      for (let iv = 0; iv < nv; iv++) { this.hide(top[iu][iv], top[iu][iv + 1]); this.hide(bot[iu][iv], bot[iu][iv + 1]); }
      this.hide(top[iu][0], bot[iu][0]);
      this.hide(top[iu][nv], bot[iu][nv]);
    };
    hideEnd(0);
    if (o.tip) {
      for (let iv = 0; iv < nv; iv++) {
        this.face([top[nu][iv], top[nu][iv + 1], bot[nu][iv + 1], bot[nu][iv]], o.tip, at(0.5, (iv + 0.5) / nv));
      }
    } else hideEnd(nu);
  }
}

/** Профиль корпуса в точке z (линейно между кольцами BODY). */
function bodyAt(z: number): number[] {
  for (let i = 0; i + 1 < BODY.length; i++) {
    const [z0] = BODY[i], [z1] = BODY[i + 1];
    if (z <= z1 || i + 2 === BODY.length) {
      const t = Math.max(0, Math.min(1, (z - z0) / (z1 - z0)));
      return BODY[i].map((v, k) => v + (BODY[i + 1][k] - v) * t);
    }
  }
  return BODY[0];
}

/** y верхней поверхности корпуса над точкой (x, z). */
function topY(z: number, x: number): number {
  const [, hw, ht, , y0] = bodyAt(z);
  return y0 - ht * Math.pow(1 - Math.pow(Math.min(1, Math.abs(x) / hw), BODY_SQ), 1 / BODY_SQ);
}

function build(): Model {
  const b = new Builder();

  // Корпус: кремовый, с красными кормовым поясом и носовым обтекателем. Полосы по хребту
  // нет намеренно: красные кили на ней терялись — на кремовом они читаются силуэтом.
  const rings = BODY.map(([z, hw, ht, hb, y0]) => b.ring(0, y0, z, hw, ht, hb, 14, BODY_SQ));
  b.loft(rings, BODY.map(([z, , , , y0]) => [0, y0, z] as V3), i => (i === 0 || i >= 8 ? 'red' : 'hull'));
  const nose = b.pt(...NOSE);
  const last = rings[rings.length - 1];
  for (let j = 0; j < last.length; j++) b.face([last[j], last[(j + 1) % last.length], nose], 'red', [0, 2, 88]);

  // Главное сопло: торцевая плита вокруг него, раструб и светящийся срез.
  const noz = [b.ring(0, 0, -76, 10.5, 10.5, 10.5, 14), b.ring(0, 0, -88, 12.5, 12.5, 12.5, 14), b.ring(0, 0, -86, 10, 10, 10, 14)];
  b.loft([rings[0], noz[0]], [[0, 0, -66], [0, 0, -66]], () => 'metal');
  // Последний центр — далеко впереди: грани кромки смотрят назад и к оси (см. tube/lip).
  b.loft(noz, [[0, 0, -82], [0, 0, -82], [0, 0, -40]], () => 'dark');
  b.face([...noz[2]], 'glow', [0, 0, -78]);

  // Фонарь кабины — отдельный «пузырь» на хребте (немного утоплен в корпус).
  const canopy = CANOPY.map(([z, w, h]) => {
    const base = topY(z, 0) + 2.5;
    return Array.from({ length: 9 }, (_, k) => {
      const a = Math.PI + (Math.PI * k) / 8;
      return b.pt(w * Math.cos(a), base + h * Math.sin(a), z);
    });
  });
  const glass = ['glassR', 'glassR', 'glassM', 'glassM', 'glassF', 'glassF'];
  b.part = 'glass';
  b.loft(canopy, CANOPY.map(([z, , h]) => [0, topY(z, 0) + 2.5 - h * 0.3, z] as V3), i => glass[i], false);

  for (const sx of [-1, 1]) {
    const side = sx < 0 ? 0 : 1;
    // Гондолы двигателей: красный воздухозаборник спереди, красный поясок (сзади видно
    // только его — без него гондола читалась пустой банкой), сопло со свечением.
    b.part = `nac${side}`;
    b.tube(sx * 52, 4, [[24, 7], [18, 10.5], [-34, 11.5], [-42, 11.4], [-56, 11], [-63, 9], [-73, 10.5], [-71, 8]], 12,
      ['red', 'metal', 'red', 'metal', 'metal', 'dark', 'dark'], ['hole', 'glow'], true);

    // Крыло в две части — до гондолы и после неё (концы спрятаны внутри гондолы),
    // с закрылками другого оттенка по задней кромке. Небольшое V: концы чуть выше.
    b.part = 'wing';
    b.slab({ a: [sx * 23.5, 1.5, 16], b: [sx * 45, 1, 2], c: [sx * 45, 1, -44], d: [sx * 23.5, 1.5, -52], t0: 6, t1: 5,
      nu: 2, nv: 4, mat: (_, iv) => (iv === 3 ? 'flap' : 'wing'), tip: null });
    b.slab({ a: [sx * 59, 1, -2], b: [sx * 104, -4, -36], c: [sx * 104, -4, -52], d: [sx * 59, 1, -44], t0: 4.5, t1: 3,
      nu: 3, nv: 3, mat: (_, iv) => (iv === 2 ? 'flap' : 'wing'), tip: 'red' });

    // Пушки на крыльях: стреляют по очереди, жёлтый дульный тормоз.
    b.part = `gun${side}`;
    b.tube(sx * GUN_X, GUN_Y, [[-50, 2.5], [-47, 4], [-26, 4], [-23, 2.3], [22, 2.3], [24, 3.3], [GUN_TIP, 3.3]], 8,
      ['metal', 'metal', 'metal', 'dark', 'yellow', 'yellow'], ['dark', 'hole']);

    // Красные гондолы на законцовках с бортовыми огнями.
    b.part = `pod${side}`;
    b.tube(sx * 106, -4, [[-30, 1], [-34, 3.4], [-54, 3.4], [-58, 2]], 8, ['red', 'red', 'red'], ['red', 'red']);

    // Два киля, разведённые наружу, с жёлтыми кончиками.
    b.part = 'fin';
    b.slab({ a: [sx * 9, topY(-32, 9) + 2.5, -32], b: [sx * 21, -40, -64], c: [sx * 23, -40, -84], d: [sx * 9, topY(-72, 9) + 2.5, -72],
      t0: 3, t1: 2, nu: 2, nv: 3, mat: () => 'red', tip: 'yellow' });
  }

  return finish(b, canopy);
}

function finish(b: Builder, canopy: number[][]): Model {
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
  const edges = new Map<string, number[]>();
  faces.forEach((f, fi) => f.v.forEach((a, k) => {
    const key = ek(a, f.v[(k + 1) % f.v.length]);
    const list = edges.get(key);
    if (list) list.push(fi); else edges.set(key, [fi]);
  }));
  faces.forEach((f, fi) => f.v.forEach((a, k) => {
    const key = ek(a, f.v[(k + 1) % f.v.length]);
    const nb = edges.get(key)!.find(x => x !== fi) ?? -1;
    f.nb.push(nb);
    if (nb < 0) f.ink.push(b.soft.has(key) ? 0 : 2);
    else f.ink.push(dot(f.n, faces[nb].n) < CREASE || faces[nb].mat !== f.mat ? 1 : 0);
  }));
  return { p, faces, canopy, pilot: scl([0, topY(20, 0) - 5.5, 20], S) };
}

// ---- математика ------------------------------------------------------------------------

/** Поворот: сначала крен вокруг собственной продольной оси, потом рысканье. */
function rot(roll: number, yaw: number): number[] {
  const cr = Math.cos(roll), sr = Math.sin(roll), cy = Math.cos(yaw), sy = Math.sin(yaw);
  return [cy * cr, -cy * sr, sy, sr, cr, 0, -sy * cr, sy * sr, cy];
}
function xf(R: number[], v: V3, T?: V3): V3 {
  const x = R[0] * v[0] + R[1] * v[1] + R[2] * v[2];
  const y = R[3] * v[0] + R[4] * v[1] + R[5] * v[2];
  const z = R[6] * v[0] + R[7] * v[1] + R[8] * v[2];
  return T ? [x + T[0], y + T[1], z + T[2]] : [x, y, z];
}
function dot(a: V3, b: V3) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function len(a: V3) { return Math.hypot(a[0], a[1], a[2]); }
function sub3(a: V3, b: V3): V3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function scl(a: V3, k: number): V3 { return [a[0] * k, a[1] * k, a[2] * k]; }
function mid3(a: V3, b: V3): V3 { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]; }
function cross(a: V3, b: V3): V3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a: V3): V3 { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
/** Нормаль многоугольника по Ньюэллу — устойчива и для неплоских четырёхугольников. */
function newell(pts: V3[]): V3 | null {
  const n: V3 = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const l = Math.hypot(n[0], n[1], n[2]);
  return l < 1e-6 ? null : [n[0] / l, n[1] / l, n[2] / l];
}
function sp(u: number, sq: number) { return Math.sign(u) * Math.pow(Math.abs(u), 2 / sq); }
function ek(a: number, b: number) { return a < b ? `${a}-${b}` : `${b}-${a}`; }
/** Свет: освещённые грани светлеют к белому, теневые темнеют к чернилам. */
function shade(hex: string, d: number): string {
  return d >= 0 ? mix(hex, '#ffffff', d * 0.32) : mix(hex, INK, Math.min(0.5, -d * 0.5));
}
