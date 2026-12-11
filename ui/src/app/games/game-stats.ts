import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Api } from '../core/api.service';
import { GameStats } from '../core/models';
import { WordPicture } from '../shared/word-picture';

/**
 * Статистика игры. Общая для всех игр: опирается только на партии и события
 * по словам (game_sessions / game_events), а не на механику конкретной игры.
 */
@Component({
  selector: 'app-game-stats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, WordPicture],
  template: `
    @if (s(); as s) {
      <div class="grid">
        <section class="card">
          <h3>Мои результаты</h3>
          <div class="tiles">
            <div class="tile"><div class="v">{{ s.totals.best | number }}</div><div class="k">рекорд</div></div>
            <div class="tile"><div class="v">{{ s.totals.plays }}</div><div class="k">партий</div></div>
            <div class="tile"><div class="v">{{ s.totals.hits }}</div><div class="k">слов сбито</div></div>
            <div class="tile"><div class="v">{{ accuracy() }}%</div><div class="k">точность</div></div>
            <div class="tile"><div class="v">{{ s.totals.avgReactionMs ? (s.totals.avgReactionMs / 1000 | number: '1.1-1') + 'с' : '—' }}</div><div class="k">средняя реакция</div></div>
            <div class="tile" title="Слово сбито минимум 3 раза и почти без промахов"><div class="v">{{ s.totals.wordsMastered }}</div><div class="k">слов освоено</div></div>
            <div class="tile"><div class="v">{{ s.totals.wordsSeen }}</div><div class="k">слов встречено</div></div>
            <div class="tile"><div class="v">×{{ s.totals.bestCombo }}</div><div class="k">лучшее комбо</div></div>
            <div class="tile"><div class="v">{{ s.totals.maxLevel || '—' }}</div><div class="k">макс. уровень</div></div>
            <div class="tile"><div class="v">{{ s.totals.minutes | number: '1.0-0' }}</div><div class="k">минут в игре</div></div>
            <div class="tile"><div class="v">{{ s.totals.today }}</div><div class="k">слов сегодня</div></div>
            <div class="tile" [title]="key() === 'star-dictation' ? 'Опечатки: буквы, которые отскочили от астероида' : 'Распознанные фразы, не совпавшие ни с одним словом на экране'"><div class="v">{{ s.totals.wrongCalls }}</div><div class="k">мимо цели</div></div>
          </div>

          <h4>Последние партии</h4>
          @if (s.recent.length) {
            <svg class="bars" [attr.viewBox]="'0 0 ' + BW + ' ' + BH" role="img" aria-label="Очки за последние партии">
              <line [attr.x1]="0" [attr.x2]="BW" [attr.y1]="BH - 16" [attr.y2]="BH - 16" class="axis" />
              @for (b of bars(); track $index) {
                <rect [attr.x]="b.x" [attr.y]="b.y" [attr.width]="b.w" [attr.height]="b.h" rx="4" [class.best]="b.best">
                  <title>{{ b.score }} очков · {{ b.hits }} слов · ур. {{ b.level }}</title>
                </rect>
              }
              <text x="0" [attr.y]="BH - 2" class="lbl">старые</text>
              <text [attr.x]="BW" [attr.y]="BH - 2" class="lbl" text-anchor="end">новые</text>
            </svg>
          } @else { <p class="muted small">Сыграй первую партию — здесь появится график очков.</p> }
        </section>

        <section class="card alt">
          <h3>Трудные слова</h3>
          @if (s.hardest.length) {
            <ul class="hard">
              @for (w of s.hardest; track w.id) {
                <li>
                  <app-word-picture [svg]="w.picture" [size]="34" />
                  <span class="ru">{{ w.ru }}</span>
                  <b class="en">{{ w.en }}</b>
                  <span class="spacer"></span>
                  <span class="cnt" title="сбито / упущено"><i class="ok">{{ w.hits }}</i> / <i class="bad">{{ w.misses }}</i></span>
                </li>
              }
            </ul>
            <p class="muted small">Упущенные слова выпадают в игре чаще, пока не начнут получаться.</p>
          } @else { <p class="muted small">Пока нет упущенных слов — так держать!</p> }

          @if (s.levels.length) {
            <h4>По уровням</h4>
            @for (l of s.levels; track l.level) {
              <div class="lvl">
                <span class="tag">{{ l.level || '—' }}</span>
                <span class="track"><i [style.width.%]="pct(l.hits, l.misses)"></i></span>
                <span class="small">{{ pct(l.hits, l.misses) | number: '1.0-0' }}% · {{ l.hits + l.misses }}</span>
              </div>
            }
          }
        </section>
      </div>
    }
  `,
  styles: `
    .grid { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: 22px; margin-top: 30px; }
    h3 { margin: 0 0 12px; font-size: 1.7rem; }
    h4 { margin: 18px 0 8px; font: 700 1.3rem var(--font-hand); }
    .tiles { grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); }
    .bars { width: 100%; height: auto; display: block; }
    .bars rect { fill: var(--blue); stroke: var(--line); stroke-width: 1.5; }
    .bars rect.best { fill: var(--marker); }
    .axis { stroke: var(--line); stroke-width: 2; stroke-linecap: round; }
    .lbl { font: 600 10px var(--font-body); fill: var(--ink-faint); }
    .hard { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
    .hard li { display: flex; align-items: center; gap: 8px; padding: 4px 8px; border-bottom: 1.5px dashed color-mix(in srgb, var(--line) 25%, transparent); }
    .ru { color: var(--ink-soft); }
    .en { font: 700 1.25rem var(--font-hand); }
    .spacer { flex: 1; }
    .cnt i { font-style: normal; font-weight: 800; }
    .ok { color: var(--good); } .bad { color: var(--bad); }
    .lvl { display: flex; align-items: center; gap: 10px; margin: 6px 0; }
    .tag { font-weight: 800; width: 28px; }
    .track { flex: 1; height: 12px; border: 2px solid var(--line); border-radius: 8px; overflow: hidden; background: var(--paper-2); }
    .track i { display: block; height: 100%; background: var(--good); }
    .small { font-size: .85rem; }
    @media (max-width: 860px) { .grid { grid-template-columns: minmax(0, 1fr); } }
  `,
})
export class GameStatsPanel {
  readonly key = input.required<string>();
  /** Меняется после каждой сохранённой партии — повод перезагрузить статистику. */
  readonly version = input(0);

  private api = inject(Api);
  protected readonly s = signal<GameStats | null>(null);
  protected readonly BW = 420;
  protected readonly BH = 120;

  constructor() {
    effect(() => {
      this.version();
      this.api.gameStats(this.key()).then(s => this.s.set(s)).catch(() => {});
    });
  }

  protected readonly accuracy = computed(() => {
    const t = this.s()?.totals;
    return t && t.hits + t.misses ? Math.round((t.hits / (t.hits + t.misses)) * 100) : 0;
  });

  protected readonly bars = computed(() => {
    const r = this.s()?.recent ?? [];
    const max = Math.max(1, ...r.map(x => x.score));
    const best = Math.max(...r.map(x => x.score));
    const slot = this.BW / Math.max(r.length, 12);
    const top = this.BH - 20;
    return r.map((x, i) => {
      const h = Math.max(3, (x.score / max) * top);
      return { x: i * slot + slot * 0.15, w: slot * 0.7, h, y: this.BH - 16 - h, score: x.score, hits: x.hits, level: x.level, best: x.score === best && best > 0 };
    });
  });

  protected pct(h: number, m: number) { return h + m ? (h / (h + m)) * 100 : 0; }
}
