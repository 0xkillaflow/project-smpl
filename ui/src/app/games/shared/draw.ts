// Общие помощники рисования на canvas для игр: мультяшные фигуры с обводкой,
// смешивание цветов и кэш картинок слов (SVG → <img>), чтобы не декодировать
// одну и ту же картинку в каждом кадре.

import { pictureSrc } from '../../shared/word-picture';

const images = new Map<string, HTMLImageElement>();
export function loadImage(src: string): HTMLImageElement {
  let img = images.get(src);
  if (!img) {
    img = new Image();
    img.src = src;
    if (images.size > 300) images.clear();
    images.set(src, img);
  }
  return img;
}
/** Заранее декодировать картинки слов из очереди, чтобы они не «моргали» при появлении. */
export function preloadPicture(svg: string) { if (svg) loadImage(pictureSrc(svg)); }

export function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

export function star(c: CanvasRenderingContext2D, x: number, y: number, r: number, n: number, rot: number) {
  c.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = rot + (i * Math.PI) / n - Math.PI / 2, rr = i % 2 ? r * 0.45 : r;
    c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  c.closePath();
}

export function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * Math.max(0, Math.min(1, t)))).join(',')})`;
}
