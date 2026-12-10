import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { HeatDay } from '../core/models';

interface Cell {
  date: string;
  x: number;
  y: number;
  level: number;
  day?: HeatDay;
  future: boolean;
  rot: number;
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** GitHub-style contribution graph, slightly wobbly like it was drawn by hand. */
@Component({
  selector: 'app-heatmap',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scroller">
      <svg [attr.viewBox]="'0 0 ' + width + ' ' + height" [attr.width]="width" [attr.height]="height" role="img"
           aria-label="Активность по дням за год" (mouseleave)="hover.set(null)">
        <defs>
          <filter id="wobble" x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence type="fractalNoise" baseFrequency="0.06" numOctaves="2" seed="4" />
            <feDisplacementMap in="SourceGraphic" scale="1.6" />
          </filter>
        </defs>
        @for (m of model().months; track m.x) {
          <text class="mlabel" [attr.x]="m.x" y="10">{{ m.label }}</text>
        }
        <text class="dlabel" x="0" [attr.y]="top + 0 * step + 9">Пн</text>
        <text class="dlabel" x="0" [attr.y]="top + 2 * step + 9">Ср</text>
        <text class="dlabel" x="0" [attr.y]="top + 4 * step + 9">Пт</text>
        <g filter="url(#wobble)">
          @for (c of model().cells; track c.date) {
            @if (!c.future) {
              <rect [attr.x]="c.x" [attr.y]="c.y" [attr.width]="size" [attr.height]="size" rx="3"
                    [attr.transform]="'rotate(' + c.rot + ' ' + (c.x + size / 2) + ' ' + (c.y + size / 2) + ')'"
                    [class]="'l' + c.level" (mouseenter)="hover.set(c)" />
            }
          }
        </g>
      </svg>
    </div>
    <div class="foot">
      <span class="tip">
        @if (hover(); as h) {
          <b>{{ fmt(h.date) }}</b> —
          @if (h.day; as d) {
            {{ d.count }} {{ plural(d.count) }}@if (d.games) { (в играх {{ d.games }})}, верно {{ d.correct }}@if (d.avgScore !== null) {, ср. оценка {{ d.avgScore }}}, {{ d.minutes }} мин
          } @else { без практики }
        } @else {
          {{ total() }} {{ plural(total()) }} за год
        }
      </span>
      <span class="legend">меньше
        @for (l of [0, 1, 2, 3, 4]; track l) { <i [class]="'l' + l"></i> }
        больше</span>
    </div>
  `,
  styles: `
    :host { display: block; }
    .scroller { overflow-x: auto; padding-bottom: 4px; }
    svg { display: block; }
    .mlabel, .dlabel { font: 600 10px var(--font-body); fill: var(--ink-faint); }
    rect { stroke: color-mix(in srgb, var(--line) 25%, transparent); stroke-width: .8; transition: opacity .1s; }
    rect:hover { stroke: var(--ink); stroke-width: 1.6; }
    .l0 { fill: var(--heat-0); background: var(--heat-0); }
    .l1 { fill: var(--heat-1); background: var(--heat-1); }
    .l2 { fill: var(--heat-2); background: var(--heat-2); }
    .l3 { fill: var(--heat-3); background: var(--heat-3); }
    .l4 { fill: var(--heat-4); background: var(--heat-4); }
    .foot { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 8px; font-size: .84rem; color: var(--ink-soft); }
    .legend { display: inline-flex; gap: 3px; align-items: center; }
    .legend i { width: 11px; height: 11px; border-radius: 3px; display: inline-block; border: 1px solid color-mix(in srgb, var(--line) 25%, transparent); }
  `,
})
export class Heatmap {
  readonly days = input.required<HeatDay[]>();
  readonly weeks = 53;
  readonly size = 12;
  readonly step = 15;
  readonly top = 16;
  readonly left = 22;
  readonly width = this.left + this.weeks * this.step + 16;
  readonly height = this.top + 7 * this.step;
  readonly hover = signal<Cell | null>(null);

  readonly total = computed(() => this.days().reduce((s, d) => s + d.count, 0));

  readonly model = computed(() => {
    const byDate = new Map(this.days().map(d => [d.date, d]));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // start on the Monday 52 weeks before this week's Monday
    const dow = (today.getDay() + 6) % 7; // 0 = Monday
    const start = new Date(today);
    start.setDate(today.getDate() - dow - (this.weeks - 1) * 7);

    const cells: Cell[] = [];
    const months: { x: number; label: string }[] = [];
    let lastMonth = -1;
    for (let w = 0; w < this.weeks; w++) {
      for (let d = 0; d < 7; d++) {
        const date = new Date(start);
        date.setDate(start.getDate() + w * 7 + d);
        const key = iso(date);
        const day = byDate.get(key);
        const x = this.left + w * this.step;
        if (d === 0 && date.getMonth() !== lastMonth && date.getDate() <= 7) {
          months.push({ x, label: MONTHS[date.getMonth()] });
          lastMonth = date.getMonth();
        }
        const c = day?.count ?? 0;
        const level = c === 0 ? 0 : c < 5 ? 1 : c < 10 ? 2 : c < 20 ? 3 : 4;
        // deterministic tiny rotation so the grid looks hand-placed
        const rot = ((w * 7 + d) * 37) % 7 - 3;
        cells.push({ date: key, x, y: this.top + d * this.step, level, day, future: date > today, rot: rot * 0.9 });
      }
    }
    return { cells, months };
  });

  fmt(date: string) {
    return new Date(date + 'T00:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'short' });
  }

  plural(n: number) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'попытка';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'попытки';
    return 'попыток';
  }
}
