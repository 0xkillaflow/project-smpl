import { mix } from './draw';

// Общая основа маленьких 3D-моделей, которые игры рисуют на обычном 2D-canvas без
// WebGL (корабль «Звёздного диктанта», тарелка «Словобоя»): векторная математика,
// нормали граней, связи рёбер для чернильной обводки и плоский свет в палитре игр.
// Сами модели, камеры и порядок отрисовки у каждой игры свои.

export type V3 = [number, number, number];

const INK = '#2a2733';

export interface Face {
  v: number[];
  mat: string;
  part: string;   // деталь: модели сортируют и рисуют грани по деталям
  n: V3;          // наружная нормаль в координатах модели
  c: V3;          // центр грани
  nb: number[];   // сосед по ребру v[k]→v[k+1]; -1 — открытый край
  ink: number[];  // 0 — не обводить, 1 — излом/граница материалов, 2 — открытый край
}

/**
 * Соседи по рёбрам и уровни обводки. Обводим не каждую грань, а только то, что
 * обвёл бы художник: открытые края (кроме спрятанных в другой детали — soft),
 * изломы круче crease (косинус угла) и границы разных материалов.
 */
export function linkEdges(faces: Face[], soft: Set<string>, crease: number) {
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
    if (nb < 0) f.ink.push(soft.has(key) ? 0 : 2);
    else f.ink.push(dot(f.n, faces[nb].n) < crease || faces[nb].mat !== f.mat ? 1 : 0);
  }));
}

export function xf(R: number[], v: V3, T?: V3): V3 {
  const x = R[0] * v[0] + R[1] * v[1] + R[2] * v[2];
  const y = R[3] * v[0] + R[4] * v[1] + R[5] * v[2];
  const z = R[6] * v[0] + R[7] * v[1] + R[8] * v[2];
  return T ? [x + T[0], y + T[1], z + T[2]] : [x, y, z];
}
/** Произведение матриц поворота 3×3 (построчно): сначала применяется b, потом a. */
export function mul(a: number[], b: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) out.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]);
  }
  return out;
}
export function dot(a: V3, b: V3) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function len(a: V3) { return Math.hypot(a[0], a[1], a[2]); }
export function sub3(a: V3, b: V3): V3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function scl(a: V3, k: number): V3 { return [a[0] * k, a[1] * k, a[2] * k]; }
export function mid3(a: V3, b: V3): V3 { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]; }
export function cross(a: V3, b: V3): V3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
export function norm(a: V3): V3 { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
/** Нормаль многоугольника по Ньюэллу — устойчива и для неплоских четырёхугольников. */
export function newell(pts: V3[]): V3 | null {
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
/** Ключ ребра без учёта направления. */
export function ek(a: number, b: number) { return a < b ? `${a}-${b}` : `${b}-${a}`; }
/** Свет: освещённые грани светлеют к белому, теневые темнеют к чернилам. */
export function shade(hex: string, d: number): string {
  return d >= 0 ? mix(hex, '#ffffff', d * 0.32) : mix(hex, INK, Math.min(0.5, -d * 0.5));
}
