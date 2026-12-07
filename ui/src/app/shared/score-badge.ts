import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, input, viewChild } from '@angular/core';
import { Sketch } from './sketch';

/** Big hand-circled score "8/10", like a teacher's mark. */
@Component({
  selector: 'app-score-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="wrap" [class]="tone()">
      <svg #svg viewBox="0 0 120 120" aria-hidden="true"></svg>
      <div class="num"><span>{{ score() }}</span><small>/10</small></div>
    </div>
  `,
  styles: `
    :host { display: inline-block; }
    .wrap { position: relative; width: 104px; height: 104px; animation: pop .45s ease both; }
    svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .num { position: absolute; inset: 0; display: flex; align-items: baseline; justify-content: center; padding-top: 22px;
           font-family: var(--font-hand); font-weight: 700; transform: rotate(-6deg); }
    .num span { font-size: 3.4rem; line-height: 1; }
    .num small { font-size: 1.2rem; color: var(--ink-soft); margin-left: 2px; }
    .good { color: var(--good); } .mid { color: #d99a00; } .bad { color: var(--bad); }
    :root[data-theme='dark'] .mid { color: #ffd84d; }
  `,
})
export class ScoreBadge {
  readonly score = input.required<number>();
  protected readonly tone = computed(() => (this.score() >= 8 ? 'good' : this.score() >= 5 ? 'mid' : 'bad'));
  private svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');

  constructor() {
    effect(() => {
      const svg = this.svg().nativeElement;
      Sketch.clear(svg);
      const sk = new Sketch(svg, this.score() * 13 + 5);
      sk.circle(svg, 60, 60, 104, { strokeWidth: 2.6, roughness: 1.6, bowing: 2 });
      sk.circle(svg, 61, 59, 98, { strokeWidth: 1.2, roughness: 1.8 });
    });
  }
}
