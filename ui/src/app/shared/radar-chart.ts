import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, effect, inject, input, viewChild } from '@angular/core';
import { Sketch } from './sketch';

export interface RadarAxis {
  label: string;
  value: number | null; // 0..10
  hint?: string;
  /** Optional emoji drawn on its own line above the label (keeps labels narrow). */
  icon?: string;
}

const PAD = 10; // breathing room around the measured drawing, in SVG units

/**
 * Hand-drawn Kiviat (radar) chart. Values are on a 0–10 scale.
 *
 * Labels have very different widths ("Общий" vs "🔦 К подлежащему"), so instead of
 * guessing a fixed viewBox we draw first, measure the real bounding box and then
 * fit the viewBox to it. That way labels never spill outside the card, the chart
 * just scales down a bit when labels are long.
 */
@Component({
  selector: 'app-radar-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg #svg viewBox="0 0 500 380" role="img" [attr.aria-label]="ariaLabel()">
      <title>{{ ariaLabel() }}</title>
    </svg>
  `,
  styles: `
    :host { display: block; }
    svg { width: 100%; height: auto; display: block; }
    :host ::ng-deep .r-grid { color: var(--ink-faint); opacity: .55; }
    :host ::ng-deep .r-axis { color: var(--ink-faint); opacity: .7; }
    :host ::ng-deep .r-data { color: var(--accent, var(--teal)); }
    :host ::ng-deep .r-dot { color: var(--ink); }
    :host ::ng-deep .r-label { font: 700 24px var(--font-hand); fill: var(--ink); }
    :host ::ng-deep .r-icon { font-size: 26px; }
    :host ::ng-deep .r-val { font: 700 16px var(--font-body); fill: var(--ink-soft); }
    /* paper-coloured halo so the "no data" text is not crossed out by grid lines */
    :host ::ng-deep .r-empty { font: 700 20px var(--font-hand); fill: var(--ink-faint);
                               stroke: var(--card); stroke-width: 7px; paint-order: stroke; }
  `,
})
export class RadarChart {
  readonly axes = input.required<RadarAxis[]>();
  readonly ariaLabel = input('Диаграмма навыков');
  readonly seed = input(7);

  private svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private root: SVGGElement | null = null;
  private destroyRef = inject(DestroyRef);

  constructor() {
    effect(() => this.draw(this.axes()));

    // getBBox() returns zeros while the chart is hidden (e.g. the Practice tab is
    // hidden behind Theory). Re-fit as soon as the element gets a real size.
    afterNextRender(() => {
      const ro = new ResizeObserver(() => this.fit());
      ro.observe(this.svg().nativeElement);
      this.destroyRef.onDestroy(() => ro.disconnect());
    });
  }


  private draw(axes: RadarAxis[]) {
    const svg = this.svg().nativeElement;
    // keep <title>, drop previous drawing
    svg.querySelectorAll('g').forEach(g => g.remove());
    const sk = new Sketch(svg, this.seed());
    const root = sk.group(svg);
    this.root = root;
    const n = axes.length;
    if (n < 3) return;

    // Drawn around the origin, the viewBox is fitted afterwards. R is kept modest on purpose:
    // labels are a fixed size, so a smaller web makes them relatively larger and easier to read.
    const cx = 0, cy = 0, R = 100;
    const pt = (i: number, r: number): [number, number] => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    };

    const grid = sk.group(root, 'r-grid');
    for (const lvl of [2.5, 5, 7.5, 10]) {
      sk.polygon(grid, axes.map((_, i) => pt(i, (R * lvl) / 10)), { strokeWidth: lvl === 10 ? 1.6 : 0.9, roughness: 0.9 });
    }
    const ax = sk.group(root, 'r-axis');
    axes.forEach((_, i) => {
      const [x, y] = pt(i, R);
      sk.line(ax, cx, cy, x, y, { strokeWidth: 0.8, roughness: 0.6 });
    });

    const hasData = axes.some(a => a.value !== null);
    if (hasData) {
      const data = sk.group(root, 'r-data');
      const pts = axes.map((a, i) => pt(i, (R * Math.max(0.3, a.value ?? 0)) / 10));
      sk.polygon(data, pts, {
        strokeWidth: 2.2, fill: 'currentColor', fillStyle: 'hachure', hachureGap: 6, hachureAngle: -41, fillWeight: 1.3,
      });
      const dots = sk.group(root, 'r-dot');
      pts.forEach(([x, y], i) => {
        if (axes[i].value !== null) sk.circle(dots, x, y, 7, { fill: 'currentColor', fillStyle: 'solid', roughness: 0.6 });
      });
    } else {
      sk.text(root, cx, cy, 'пока нет данных', 'r-empty');
    }

    const labels = sk.group(root);
    axes.forEach((a, i) => {
      const [x, y] = pt(i, R + 22);
      // side labels grow outwards; top/bottom ones are centred over the axis
      const side = Math.abs(x - cx) < 8 ? 0 : x > cx ? 1 : -1;
      const anchor = side === 0 ? 'middle' : side > 0 ? 'start' : 'end';
      // stack: [icon] / label / value. Upper labels grow upwards, lower ones downwards.
      const lines = (a.icon ? 1 : 0) + 1 + (a.value !== null ? 1 : 0);
      const lineH = 23;
      const up = y < cy - R * 0.3;
      const down = y > cy + R * 0.3;
      let yy = up ? y - (lines - 1) * lineH : down ? y + 6 : y - ((lines - 1) * lineH) / 2;

      const g = sk.group(labels);
      if (a.hint) {
        const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
        title.textContent = a.hint;
        g.appendChild(title);
      }
      if (a.icon) { sk.text(g, x, yy, a.icon, 'r-icon', anchor); yy += lineH; }
      sk.text(g, x, yy, a.label, 'r-label', anchor);
      yy += lineH - 2;
      if (a.value !== null) sk.text(g, x, yy, a.value.toFixed(1), 'r-val', anchor);
    });
    this.fit();
  }

  /** Fits the viewBox to whatever was drawn (labels included). */
  private fit() {
    if (!this.root) return;
    const b = this.root.getBBox();
    if (!b.width || !b.height) return; // hidden: ResizeObserver will call us again
    this.svg().nativeElement.setAttribute('viewBox',
      `${b.x - PAD} ${b.y - PAD} ${b.width + PAD * 2} ${b.height + PAD * 2}`);
  }
}
