import { Pt } from './ship';

// Небесные тела фона «Звёздного диктанта».
//
// Раньше планета и луна висели на месте, хотя всё вокруг неслось на нас, — это
// разрушало ощущение полёта. Теперь они живут в той же перспективе, что и звёзды
// (та же точка схода и та же проекция 1/z): появляются крошечными у VP и, вырастая,
// уходят за край экрана. Они «дальше от оси полёта», чем звёзды, поэтому плывут
// неторопливо и крупно — как и положено далёким громадам.
//
// Слова летят от VP вниз-в-стороны к кораблю, поэтому тела уводим вбок и чуть
// вверх: угол подобран так, чтобы низ тела не опускался под линию горизонта, где
// начинается коридор слов. Вдобавок тела рисуются раньше слов — даже на миг
// оказавшись рядом со словом у точки схода, они не могут его заслонить.

type Kind = 'ringed' | 'moon' | 'giant' | 'mars';
interface Body { kind: Kind; dx: number; dy: number; rad: number; z: number; tilt: number; alt: boolean }

const INK = '#2a2733';
const K = 110;     // масштаб проекции — как у звёзд в engine.ts
const D = 4;       // боковое удаление тел (у звёзд ~1)
const START = 60;  // на каком расстоянии от точки схода тело рождается, px
const FADE = 60;   // за сколько пикселей пути оно проступает из дымки
// Следующее тело запускаем, когда предыдущее отошло от точки схода на столько пикселей.
// Ждать, пока оно уйдёт за край, нельзя: из-за перспективы тело долго остаётся
// крошечным, и небо надолго пустело.
const NEXT_AT = 115;
const MAX = 3;
// Радиус тела в долях его удаления от оси: чем больше, тем крупнее оно к краю экрана.
const SIZE: Record<Kind, [number, number]> = { ringed: [0.15, 0.19], moon: [0.08, 0.11], giant: [0.19, 0.24], mars: [0.1, 0.13] };
const KINDS: Kind[] = ['ringed', 'moon', 'giant', 'mars'];

export class Sky {
  private bodies: Body[];
  private wait = 3;
  private side = 1; // сторона последнего запущенного тела: новые чередуются слева/справа

  constructor(private readonly vp: Pt, private readonly w: number) {
    // Сразу два тела в кадре: планета с кольцом слева и луна справа — как на прежнем фоне.
    this.bodies = [this.make('ringed', -1, 170), this.make('moon', 1, 290)];
  }

  /** speed — скорость полёта (та же, что у звёзд, но с нижним порогом: в меню тела не замирают). */
  update(dt: number, speed: number) {
    for (const b of this.bodies) b.z -= dt * 0.22 * speed;
    this.bodies = this.bodies.filter(b => !this.gone(b));
    this.wait -= dt * speed;
    const newest = this.bodies[this.bodies.length - 1];
    if (this.bodies.length < MAX && this.wait <= 0 && (!newest || (K * D) / newest.z > NEXT_AT)) {
      // Стороны чередуются, а вид — не тот, что уже летит.
      this.side = -this.side;
      const kinds = KINDS.filter(k => !this.bodies.some(b => b.kind === k));
      this.bodies.push(this.make(kinds[Math.floor(Math.random() * kinds.length)], this.side, START));
      this.wait = 2 + Math.random() * 5;
    }
  }

  draw(c: CanvasRenderingContext2D) {
    for (const b of [...this.bodies].sort((a, q) => q.z - a.z)) {
      const s = K / b.z;
      const a = Math.max(0, Math.min(1, (D * s - START) / FADE));
      if (a <= 0) continue;
      const r = b.rad * s;
      c.save();
      c.globalAlpha = a;
      c.translate(this.vp.x + b.dx * s, this.vp.y + b.dy * s);
      const lw = Math.max(1, Math.min(3, r / 13));
      c.lineWidth = lw;
      c.strokeStyle = INK;
      if (b.kind === 'ringed') ringed(c, r, b.tilt, b.alt, lw);
      else if (b.kind === 'moon') moon(c, r, b.alt, lw);
      else if (b.kind === 'giant') giant(c, r, b.tilt, b.alt, lw);
      else mars(c, r, b.alt, lw);
      c.restore();
    }
  }

  private make(kind: Kind, side: number, dist: number): Body {
    const [lo, hi] = SIZE[kind];
    const rho = lo + Math.random() * (hi - lo);
    // Низ тела = sin(θ) − ρ от пути над горизонтом: держим его выше линии VP (с запасом).
    const th = Math.asin(Math.max(0, rho - 0.08)) + 0.05 + Math.random() * 0.25;
    return {
      kind, dx: side * Math.cos(th) * D, dy: -Math.sin(th) * D, rad: rho * D, z: (K * D) / dist,
      tilt: -0.35 + (Math.random() - 0.5) * 0.3, alt: Math.random() < 0.5,
    };
  }

  private gone(b: Body): boolean {
    const s = K / b.z, x = this.vp.x + b.dx * s, y = this.vp.y + b.dy * s, r = b.rad * s * 1.8; // 1.8 — с запасом на кольцо
    return b.z < 0.2 || x + r < 0 || x - r > this.w || y + r < 0;
  }
}

// ---- рисунки тел (в своих координатах: центр в 0,0) -------------------------------

function disc(c: CanvasRenderingContext2D, r: number, fill: string) {
  c.fillStyle = fill;
  c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
}

/** Общая отделка: тень-полумесяц справа-снизу (свет — слева-сверху, как у корабля), блик и контур. */
function finish(c: CanvasRenderingContext2D, r: number, lw: number) {
  c.save();
  c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.clip();
  c.fillStyle = 'rgba(42,39,51,.26)';
  c.beginPath();
  c.arc(0, 0, r * 1.1, 0, Math.PI * 2);
  c.moveTo(-r * 0.3 + r * 1.02, -r * 0.35);
  c.arc(-r * 0.3, -r * 0.35, r * 1.02, 0, Math.PI * 2, true);
  c.fill();
  c.restore();
  c.strokeStyle = 'rgba(255,255,255,.55)';
  c.lineCap = 'round';
  c.lineWidth = Math.max(1, r * 0.08);
  c.beginPath(); c.arc(0, 0, r * 0.74, Math.PI * 1.08, Math.PI * 1.42); c.stroke();
  c.strokeStyle = INK;
  c.lineWidth = lw;
  c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.stroke();
}

function clipDisc(c: CanvasRenderingContext2D, r: number, paint: () => void) {
  c.save();
  c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.clip();
  paint();
  c.restore();
}

/** Планета с кольцом: задняя половина кольца — до шара, передняя — после, кольцо «обнимает» шар. */
function ringed(c: CanvasRenderingContext2D, r: number, tilt: number, alt: boolean, lw: number) {
  c.rotate(tilt);
  const ring = alt ? '#7ec8e3' : '#ffd166';
  const rw = Math.max(1.5, r * 0.14);
  c.strokeStyle = ring;
  c.lineWidth = rw;
  c.beginPath(); c.ellipse(0, 0, r * 1.75, r * 0.42, 0, Math.PI, Math.PI * 2); c.stroke();
  disc(c, r, alt ? '#f7a8b8' : '#b886c8');
  clipDisc(c, r, () => {
    c.fillStyle = 'rgba(255,255,255,.22)';
    for (const [y, h] of [[-0.55, 0.2], [-0.14, 0.14], [0.27, 0.23]]) c.fillRect(-r, y * r, r * 2, h * r);
  });
  finish(c, r, lw);
  c.strokeStyle = ring;
  c.lineWidth = rw;
  c.beginPath(); c.ellipse(0, 0, r * 1.75, r * 0.42, 0, 0, Math.PI); c.stroke();
  c.strokeStyle = INK;
  c.lineWidth = lw * 0.7;
  c.beginPath(); c.ellipse(0, 0, r * 1.75 + rw / 2, r * 0.42 + rw / 2, 0, 0.05, Math.PI - 0.05); c.stroke();
}

function moon(c: CanvasRenderingContext2D, r: number, alt: boolean, lw: number) {
  disc(c, r, alt ? '#e6e1ee' : '#ffe9a8');
  clipDisc(c, r, () => {
    c.fillStyle = alt ? '#cbc4d8' : '#f2d27e';
    for (const [x, y, s] of [[-0.3, -0.25, 0.2], [0.3, 0.25, 0.15], [-0.1, 0.45, 0.125], [0.42, -0.35, 0.1], [-0.55, 0.2, 0.09]]) {
      c.beginPath(); c.arc(x * r, y * r, s * r, 0, Math.PI * 2); c.fill();
    }
  });
  finish(c, r, lw);
}

/** Газовый гигант: наклонные полосы и красное пятно-вихрь. */
function giant(c: CanvasRenderingContext2D, r: number, tilt: number, alt: boolean, lw: number) {
  disc(c, r, alt ? '#8cc084' : '#7ec8e3');
  clipDisc(c, r, () => {
    c.rotate(tilt * 0.5);
    [-0.72, -0.38, 0.02, 0.4, 0.7].forEach((y, i) => {
      c.fillStyle = i % 2 ? 'rgba(255,255,255,.22)' : 'rgba(42,39,51,.13)';
      c.fillRect(-r * 1.2, y * r, r * 2.4, r * (i % 2 ? 0.12 : 0.17));
    });
    c.fillStyle = '#ef6f6c';
    c.strokeStyle = INK;
    c.lineWidth = lw * 0.6;
    c.beginPath(); c.ellipse(r * 0.3, r * 0.2, r * 0.2, r * 0.11, 0, 0, Math.PI * 2); c.fill(); c.stroke();
  });
  finish(c, r, lw);
}

/** Маленькая рыжая планета: материки и полярная шапка. */
function mars(c: CanvasRenderingContext2D, r: number, alt: boolean, lw: number) {
  disc(c, r, alt ? '#f4a259' : '#ef8f6c');
  clipDisc(c, r, () => {
    c.fillStyle = alt ? 'rgba(239,111,108,.7)' : 'rgba(184,134,200,.55)';
    c.beginPath(); c.ellipse(-r * 0.25, r * 0.12, r * 0.38, r * 0.2, 0.4, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.ellipse(r * 0.32, -r * 0.22, r * 0.22, r * 0.14, -0.3, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#fff6e3';
    c.beginPath(); c.ellipse(0, -r * 0.94, r * 0.5, r * 0.22, 0, 0, Math.PI * 2); c.fill();
  });
  finish(c, r, lw);
}
