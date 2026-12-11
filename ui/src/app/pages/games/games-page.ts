import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api.service';
import { GameSummary } from '../../core/models';
import { Doodle } from '../../shared/doodle';

/** Раздел «Игры»: список игр с личным рекордом. */
@Component({
  selector: 'app-games-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, DecimalPipe, DatePipe, Doodle],
  template: `
    <div class="page">
      <header>
        <h1><span class="marker">Игры</span></h1>
        <p class="muted lead">Слова учатся быстрее, когда их нужно произнести, услышать и написать — и вовремя.</p>
      </header>

      @if (error()) { <div class="alert bad">{{ error() }}</div> }

      <div class="games">
        @for (g of games(); track g.key; let i = $index) {
          <a class="card game" [class.alt]="i % 2" [routerLink]="['/games', g.key]">
            <div class="tv-mini" [attr.data-game]="g.key" aria-hidden="true"><span>{{ g.emoji }}</span></div>
            <div class="body">
              <h2>{{ g.title }}</h2>
              <p class="muted">{{ g.subtitle }}</p>
              <div class="row small stats">
                @if (g.plays) {
                  <span>🏆 {{ g.best | number }}</span>
                  <span>🎯 {{ g.hits }} слов</span>
                  <span>▶ {{ g.plays }} {{ plural(g.plays) }}</span>
                  @if (g.lastAt) { <span class="faint">{{ g.lastAt | date: 'd MMM' }}</span> }
                } @else {
                  <span class="faint">ещё не играл</span>
                }
                <span class="spacer"></span>
                <span class="go">играть <app-doodle name="arrow" [size]="22" /></span>
              </div>
            </div>
          </a>
        }
        <div class="card flat soon">
          <app-doodle name="spark" [size]="34" />
          <h3>Скоро новые игры</h3>
          <p class="muted small">Другие механики на тех же словах — и общая статистика в профиле.</p>
        </div>
      </div>
    </div>
  `,
  styles: `
    header { margin-bottom: 22px; }
    .lead { font-size: 1.05rem; margin: 4px 0 0; }
    .games { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); gap: 22px; }
    .game { display: flex; gap: 18px; align-items: center; text-decoration: none; color: inherit; transition: transform .15s; }
    .game:hover { transform: translate(-2px, -2px) rotate(-.4deg); }
    .body { flex: 1; min-width: 0; }
    h2 { margin: 0; }
    .tv-mini {
      flex: none; width: 96px; height: 78px; border: 3px solid var(--line); border-radius: 18px 14px 20px 16px; background: #eaa35c;
      display: grid; place-items: center; box-shadow: var(--shadow-sm); position: relative;
    }
    /* Цвет корпуса — как у телевизора внутри игры, чтобы карточку узнавали. */
    .tv-mini[data-game='star-dictation'] { background: #7fc9b8; border-radius: 24px 20px 26px 22px; }
    .tv-mini span { width: 70px; height: 52px; border-radius: 12px / 14px; background: #1d2350; border: 2.5px solid var(--line);
                    display: grid; place-items: center; font-size: 1.8rem; }
    .tv-mini::before, .tv-mini::after { content: ''; position: absolute; top: -16px; width: 3px; height: 18px; background: var(--line); border-radius: 2px; }
    .tv-mini::before { left: 38px; transform: rotate(-28deg); }
    .tv-mini::after { left: 54px; transform: rotate(24deg); }
    .row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .stats { margin-top: 8px; }
    .spacer { flex: 1; }
    .faint { color: var(--ink-faint); }
    .go { display: inline-flex; align-items: center; gap: 4px; font: 700 1.25rem var(--font-hand); }
    .soon { display: flex; flex-direction: column; justify-content: center; align-items: flex-start; border-style: dashed; }
    .soon h3 { margin: 6px 0 2px; }
  `,
})
export class GamesPage {
  private api = inject(Api);
  readonly games = signal<GameSummary[]>([]);
  readonly error = signal('');

  constructor() {
    this.api.games().then(g => this.games.set(g)).catch(e => this.error.set(e.message));
  }

  plural(n: number) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'партия';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'партии';
    return 'партий';
  }
}
