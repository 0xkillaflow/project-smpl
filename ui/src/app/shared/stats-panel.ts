import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { DecimalPipe, PercentPipe } from '@angular/common';
import { TopicStats, TrainerInfo } from '../core/models';
import { RadarAxis, RadarChart } from './radar-chart';
import { Sparkline } from './sparkline';

/**
 * Reusable statistics block for any trainer: totals, daily goal, Kiviat chart
 * (skills or categories), recent scores and typical mistakes. It depends only
 * on the generic TopicStats/TrainerInfo contract.
 */
@Component({
  selector: 'app-stats-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RadarChart, Sparkline, DecimalPipe, PercentPipe],
  template: `
    <section class="card alt panel">
      <div class="row head">
        <h3>Статистика</h3>
        <span class="spacer"></span>
        <button class="btn ghost small" (click)="showScale.set(!showScale())" [attr.aria-expanded]="showScale()">шкала 1–10</button>
      </div>

      @if (showScale()) {
        <ol class="scale rise">
          @for (r of trainer().scoreScale; track r.score) {
            <li [class.pass]="r.score >= 8"><b>{{ r.score }}</b> <span class="t">{{ r.title }}</span> — {{ r.text }}</li>
          }
          <li class="note">Перевод засчитывается от 8 баллов, и только вместе с верно выбранным типом ответ считается правильным.</li>
        </ol>
      }

      @if (stats(); as s) {
        <div class="goal">
          <div class="row small"><b>Сегодня</b><span class="spacer"></span>{{ s.totals.today }} / {{ s.totals.dailyGoal }}</div>
          <div class="bar"><i [style.width.%]="goalPct()"></i></div>
        </div>

        <div class="tiles">
          <div class="tile"><div class="v">{{ s.totals.attempts }}</div><div class="k">попыток</div></div>
          <div class="tile"><div class="v">{{ s.totals.accuracy === null ? '—' : (s.totals.accuracy | percent: '1.0-0') }}</div><div class="k">верно</div></div>
          <div class="tile" title="Средняя оценка за последние 20 ответов (в скобках — за всё время)">
            <div class="v">{{ s.totals.avgScoreRecent === null ? '—' : (s.totals.avgScoreRecent | number: '1.1-1') }}</div>
            <div class="k">оценка @if (s.totals.avgScore !== null) { ({{ s.totals.avgScore | number: '1.1-1' }}) }</div>
          </div>
          <div class="tile" title="Подряд верных ответов: сейчас / рекорд">
            <div class="v">{{ s.totals.currentStreak }}<small class="faint">/{{ s.totals.bestStreak }}</small></div><div class="k">серия 🔥</div>
          </div>
        </div>

        <div class="tabs mini">
          <button class="tab" [class.active]="mode() === 'skills'" (click)="mode.set('skills')">Навыки</button>
          <button class="tab" [class.active]="mode() === 'cats'" (click)="mode.set('cats')">{{ trainer().choiceLabel }}</button>
        </div>
        <app-radar-chart [axes]="axes()" [style.--accent]="mode() === 'skills' ? 'var(--teal)' : 'var(--violet)'"
                         [ariaLabel]="mode() === 'skills' ? 'Навыки' : trainer().choiceLabel" />
        <p class="faint small center caption">
          @if (mode() === 'skills') { средние за последние 50 ответов, 0–10 } @else { доля полностью верных ответов по типам, 0–10 }
        </p>

        <h4 class="hand sub">Последние ответы</h4>
        <app-sparkline [points]="s.recent" />

        @if (s.confusions.length || s.errorTags.length) {
          <hr class="squiggle" />
          @if (s.confusions.length) {
            <h4 class="hand sub">Чаще всего путаешь</h4>
            <ul class="list">
              @for (c of s.confusions; track c.expected + c.selected) {
                <li>{{ catLabel(c.expected) }} <span class="faint">→ выбрал</span> {{ catLabel(c.selected) }} <span class="badge">×{{ c.count }}</span></li>
              }
            </ul>
          }
          @if (s.errorTags.length) {
            <h4 class="hand sub">Типичные ошибки</h4>
            <div class="row tags">
              @for (t of s.errorTags; track t.tag) { <span class="badge warn">{{ skillLabel(t.tag) }} ×{{ t.count }}</span> }
            </div>
          }
        }

        <div class="row small faint meta">
          <!-- Practice is endless and random, so instead of "passed X of Y" we show how much of the
               sentence pool has come up and how many full laps over all sentences are done. -->
          <span title="Фразы идут в случайном порядке без конца. Чем реже фраза попадалась, тем выше шанс, что она выпадет; фразы с ошибками возвращаются чаще. Круг — каждая фраза показана ещё раз.">
            встречено {{ s.totals.uniqueExercises }} из {{ s.totals.totalExercises }} фраз
            @if (s.totals.laps > 0) { · кругов: {{ s.totals.laps }} }
            <span class="info-dot">?</span>
          </span>
          @if (s.totals.avgDurationMs) { <span>· ~{{ (s.totals.avgDurationMs / 1000) | number: '1.0-0' }} с на ответ</span> }
          @if (s.totals.skipped) { <span>· пропущено {{ s.totals.skipped }}</span> }
        </div>
      } @else {
        <div class="center pad"><span class="spinner"></span></div>
      }
    </section>
  `,
  styles: `
    .panel { padding-top: 16px; }
    .head h3 { margin: 0; font-size: 1.9rem; }
    .goal { margin: 8px 0 14px; }
    .bar { height: 12px; border: 2px solid var(--line); border-radius: 8px 3px 9px 4px; overflow: hidden; background: var(--paper-2); margin-top: 3px; }
    .bar i { display: block; height: 100%; background: repeating-linear-gradient(-45deg, var(--teal) 0 6px, color-mix(in srgb, var(--teal) 60%, transparent) 6px 10px); transition: width .4s ease; }
    .tiles { grid-template-columns: repeat(2, 1fr); }
    .tile .v small { font-size: 1.1rem; }
    .tabs.mini { margin: 18px 0 4px; }
    .tabs.mini .tab { font-size: 1.25rem; padding: 2px 12px 0; }
    .caption { margin-top: -6px; }
    .sub { font-size: 1.35rem; margin: 14px 0 4px; }
    .list { margin: 0; padding-left: 1.1em; font-size: .92rem; }
    .list li { margin: 3px 0; }
    .tags { gap: 6px; }
    .meta { margin-top: 14px; gap: 6px; }
    .pad { padding: 40px; }
    .info-dot { display: inline-grid; place-items: center; width: 15px; height: 15px; border: 1.5px solid currentColor;
                border-radius: 50%; font-size: .68rem; font-weight: 800; cursor: help; margin-left: 2px; }
    .scale { margin: 10px 0 6px; padding: 10px 12px 10px 14px; list-style: none; font-size: .86rem; background: var(--paper-2);
             border: 1.5px dashed var(--line); border-radius: 12px; }
    .scale li { margin: 3px 0; }
    .scale b { font-family: var(--font-hand); font-size: 1.25rem; display: inline-block; width: 22px; }
    .scale .t { font-weight: 800; }
    .scale li.pass b { color: var(--good); }
    .scale .note { margin-top: 8px; color: var(--ink-soft); font-style: italic; }
  `,
})
export class StatsPanel {
  readonly stats = input<TopicStats | null>(null);
  readonly trainer = input.required<TrainerInfo>();
  readonly mode = signal<'skills' | 'cats'>('skills');
  readonly showScale = signal(false);

  readonly goalPct = computed(() => {
    const t = this.stats()?.totals;
    return t ? Math.min(100, (t.today / Math.max(1, t.dailyGoal)) * 100) : 0;
  });

  readonly axes = computed<RadarAxis[]>(() => {
    const s = this.stats();
    if (!s) return [];
    if (this.mode() === 'skills') {
      return s.skills.map(k => ({ label: k.label, value: k.value, hint: `${k.description} (${k.samples} отв.)` }));
    }
    return s.categories.map(c => ({
      // emoji goes on its own line above the name so labels stay narrow and fit the chart
      icon: c.emoji,
      label: c.label,
      value: c.attempts ? (c.correct / c.attempts) * 10 : null,
      hint: `${c.english}: ${c.correct}/${c.attempts} верно`,
    }));
  });

  catLabel(key: string) {
    const c = this.trainer().categories.find(x => x.key === key);
    return c ? `${c.emoji} ${c.label}` : key;
  }

  skillLabel(key: string) {
    return this.trainer().skills.find(x => x.key === key)?.label ?? key;
  }
}
