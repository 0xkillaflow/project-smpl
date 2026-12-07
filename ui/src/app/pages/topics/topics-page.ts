import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api.service';
import { Auth } from '../../core/auth';
import { TopicListItem } from '../../core/models';
import { Doodle } from '../../shared/doodle';

@Component({
  selector: 'app-topics-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, DecimalPipe, Doodle],
  template: `
    <div class="page">
      <header class="hero">
        <div>
          <h1>Привет, <span class="marker">{{ auth.user()?.displayName || auth.user()?.username }}</span>!</h1>
          <p class="muted lead">Выбери тему: короткая теория и бесконечная практика с разбором каждой фразы.</p>
        </div>
        <svg class="hero-art" viewBox="0 0 220 140" aria-hidden="true">
          <g fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M30 104c-4-24 2-52 8-74 30-6 66-6 96 0 6 24 8 50 4 74-34 6-74 6-108 0z" />
            <path d="M58 52c10-8 24-9 32-1 6 7 2 15-8 19-6 3-9 7-8 14" /><path d="M74 96v1" />
            <path d="M150 40c14-6 30-4 42 4M156 60c12-3 26-1 36 6M152 82c13 0 25 4 34 11" opacity=".55" />
            <path d="M140 120c18-6 40-6 58 0" stroke-dasharray="3 7" />
          </g>
          <path d="M166 18l3 7 7 1-5 5 1.5 7-6.5-3.6-6.5 3.6L161 31l-5-5 7-1z" fill="var(--marker)" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
        </svg>
      </header>

      @if (error()) { <div class="alert bad">{{ error() }}</div> }

      <div class="topics">
        @for (t of topics(); track t.id; let i = $index) {
          <a class="card topic" [class.alt]="i % 2" [routerLink]="['/t', t.slug]">
            <div class="row">
              <span class="emoji">{{ t.emoji }}</span>
              <span class="spacer"></span>
              <span class="badge">{{ t.exercises }} фраз</span>
            </div>
            <h2>{{ t.title }}</h2>
            <p class="muted">{{ t.subtitle }}</p>
            <div class="row small stats">
              @if (t.attempts) {
                <span>✎ {{ t.attempts }} {{ plural(t.attempts) }}</span>
                <span>✓ {{ (t.correct / t.attempts) * 100 | number: '1.0-0' }}%</span>
                @if (t.avgScore !== null) { <span>★ {{ t.avgScore }}</span> }
              } @else {
                <span class="faint">ещё не начато</span>
              }
              <span class="spacer"></span>
              <span class="go">начать <app-doodle name="arrow" [size]="22" /></span>
            </div>
          </a>
        }
        <div class="card flat soon">
          <app-doodle name="spark" [size]="34" />
          <h3>Скоро новые темы</h3>
          <p class="muted small">Времена, артикли, фразовые глаголы — и тренажёры с другой механикой.</p>
        </div>
      </div>
    </div>
  `,
  styles: `
    .hero { display: flex; align-items: center; justify-content: space-between; gap: 20px; margin: 10px 0 28px; }
    .lead { font-size: 1.1rem; max-width: 560px; }
    .hero-art { width: 220px; color: var(--ink-soft); flex-shrink: 0; }
    .topics { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 26px; }
    .topic { text-decoration: none; display: block; transition: transform .12s ease; }
    .topic:hover { transform: rotate(-0.6deg) translateY(-3px); }
    .topic h2 { margin: 10px 0 4px; }
    .emoji { font-size: 2.4rem; display: inline-block; transform: rotate(-8deg); }
    .stats { gap: 12px; margin-top: 12px; font-weight: 700; }
    .go { display: inline-flex; align-items: center; gap: 4px; font-family: var(--font-hand); font-size: 1.35rem; }
    .soon { border-style: dashed; color: var(--ink-soft); display: flex; flex-direction: column; justify-content: center; }
    .soon h3 { margin: 8px 0 2px; }
    @media (max-width: 640px) { .hero-art { display: none; } }
  `,
})
export class TopicsPage {
  private api = inject(Api);
  readonly auth = inject(Auth);
  readonly topics = signal<TopicListItem[]>([]);
  readonly error = signal('');

  plural(n: number) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'ответ';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'ответа';
    return 'ответов';
  }

  constructor() {
    this.api.topics().then(t => this.topics.set(t)).catch(e => this.error.set(e.message));
  }
}
