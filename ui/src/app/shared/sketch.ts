import rough from 'roughjs';
import type { RoughSVG } from 'roughjs/bin/svg';
import type { Options } from 'roughjs/bin/core';

/**
 * Helpers around rough.js. All strokes use `currentColor`, so colours come from
 * CSS (`color: var(--teal)` on a wrapping <g>) and follow light/dark themes.
 */
export class Sketch {
  readonly rc: RoughSVG;
  constructor(readonly svg: SVGSVGElement, private seed = 11) {
    this.rc = rough.svg(svg);
  }

  private opts(o: Options = {}): Options {
    return { stroke: 'currentColor', strokeWidth: 1.4, roughness: 1.1, bowing: 1.2, seed: this.seed, ...o };
  }

  group(parent: SVGElement, cls = ''): SVGGElement {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    if (cls) g.setAttribute('class', cls);
    parent.appendChild(g);
    return g;
  }

  polygon(parent: SVGElement, pts: [number, number][], o: Options = {}) {
    parent.appendChild(this.rc.polygon(pts, this.opts(o)));
  }
  line(parent: SVGElement, x1: number, y1: number, x2: number, y2: number, o: Options = {}) {
    parent.appendChild(this.rc.line(x1, y1, x2, y2, this.opts(o)));
  }
  path(parent: SVGElement, pts: [number, number][], o: Options = {}) {
    parent.appendChild(this.rc.linearPath(pts, this.opts(o)));
  }
  curve(parent: SVGElement, pts: [number, number][], o: Options = {}) {
    parent.appendChild(this.rc.curve(pts, this.opts(o)));
  }
  circle(parent: SVGElement, x: number, y: number, d: number, o: Options = {}) {
    parent.appendChild(this.rc.circle(x, y, d, this.opts(o)));
  }
  rect(parent: SVGElement, x: number, y: number, w: number, h: number, o: Options = {}) {
    parent.appendChild(this.rc.rectangle(x, y, w, h, this.opts(o)));
  }

  text(parent: SVGElement, x: number, y: number, s: string, cls = '', anchor: 'start' | 'middle' | 'end' = 'middle') {
    const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    t.setAttribute('x', String(x));
    t.setAttribute('y', String(y));
    t.setAttribute('text-anchor', anchor);
    t.setAttribute('dominant-baseline', 'middle');
    if (cls) t.setAttribute('class', cls);
    t.textContent = s;
    parent.appendChild(t);
    return t;
  }

  static clear(el: Element) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }
}
