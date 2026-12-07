import { ChangeDetectionStrategy, Component, ElementRef, effect, input, viewChild } from '@angular/core';
import { Sketch } from './sketch';

export interface SparkPoint {
  score: number | null;
  correct: boolean;
  skipped: boolean;
}

/** Hand-drawn line of recent scores (1–10) with the pass line at 8. */
@Component({
  selector: 'app-sparkline',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<svg #svg [attr.viewBox]="'0 0 ' + W + ' ' + H" role="img" aria-label="Последние оценки"></svg>`,
  styles: `
    :host { display: block; }
    svg { width: 100%; height: auto; display: block; overflow: visible; }
    :host ::ng-deep .s-pass { color: var(--good); opacity: .6; }
    :host ::ng-deep .s-line { color: var(--blue); }
    :host ::ng-deep .s-good { color: var(--good); }
    :host ::ng-deep .s-bad { color: var(--bad); }
    :host ::ng-deep .s-skip { color: var(--ink-faint); }
    :host ::ng-deep .s-lbl { font: 600 11px var(--font-body); fill: var(--ink-faint); }
    :host ::ng-deep .s-empty { font: 600 17px var(--font-hand); fill: var(--ink-faint); }
  `,
})
export class Sparkline {
  readonly points = input.required<SparkPoint[]>();
  readonly pass = input(8);
  protected readonly W = 420;
  protected readonly H = 110;
  private svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');

  constructor() {
    effect(() => this.draw(this.points()));
  }

  private draw(points: SparkPoint[]) {
    const svg = this.svg().nativeElement;
    Sketch.clear(svg);
    const sk = new Sketch(svg, 3);
    const padL = 18, padR = 8, padT = 10, padB = 14;
    const w = this.W - padL - padR, h = this.H - padT - padB;
    const y = (v: number) => padT + h - ((v - 1) / 9) * h;

    const passG = sk.group(svg, 's-pass');
    sk.line(passG, padL, y(this.pass()), this.W - padR, y(this.pass()), { strokeLineDash: [6, 6], roughness: 0.4 });
    sk.text(svg, 2, y(10), '10', 's-lbl', 'start');
    sk.text(svg, 2, y(this.pass()), String(this.pass()), 's-lbl', 'start');
    sk.text(svg, 2, y(1), '1', 's-lbl', 'start');

    if (!points.length) {
      sk.text(svg, this.W / 2, this.H / 2, 'здесь появится график оценок', 's-empty');
      return;
    }
    const n = Math.max(points.length, 2);
    const x = (i: number) => padL + (points.length === 1 ? w / 2 : (i * w) / (n - 1));
    const scored = points.map((p, i) => ({ p, i })).filter(d => d.p.score !== null);
    if (scored.length > 1) {
      sk.curve(sk.group(svg, 's-line'), scored.map(d => [x(d.i), y(d.p.score!)] as [number, number]), { strokeWidth: 1.8, roughness: 0.8 });
    }
    points.forEach((p, i) => {
      const cls = p.skipped ? 's-skip' : p.correct ? 's-good' : 's-bad';
      const yy = p.score === null ? y(1) : y(p.score);
      sk.circle(sk.group(svg, cls), x(i), yy, p.skipped ? 5 : 7, { fill: 'currentColor', fillStyle: 'solid', roughness: 0.5 });
    });
  }
}
