import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api.service';
import { GameDetail } from '../../core/models';
import { GameStatsPanel } from '../../games/game-stats';
import { StarDictation } from '../../games/star-dictation/star-dictation';
import { WordBlaster } from '../../games/word-blaster/word-blaster';

/** Страница игры: сама игра (по ключу) + общая статистика под ней. */
@Component({
  selector: 'app-game-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, WordBlaster, StarDictation, GameStatsPanel],
  template: `
    <div class="page">
      <a routerLink="/games" class="back">← все игры</a>
      @if (error()) { <div class="alert bad">{{ error() }}</div> }
      @if (detail(); as d) {
        @switch (d.game.key) {
          @case ('word-blaster') { <app-word-blaster [detail]="d" (finished)="version.set(version() + 1)" /> }
          @case ('star-dictation') { <app-star-dictation [detail]="d" (finished)="version.set(version() + 1)" /> }
          @default { <div class="alert bad">Эта игра пока не поддерживается интерфейсом.</div> }
        }
        <app-game-stats [key]="d.game.key" [version]="version()" />
      } @else if (!error()) {
        <div class="center"><span class="spinner"></span></div>
      }
    </div>
  `,
  styles: `
    .back { font: 700 1.2rem var(--font-hand); text-decoration: none; color: var(--ink-soft); }
    .back:hover { color: var(--ink); }
  `,
})
export class GamePage {
  /** Ключ игры из URL (withComponentInputBinding). */
  readonly key = input.required<string>();
  private api = inject(Api);
  readonly detail = signal<GameDetail | null>(null);
  readonly error = signal('');
  readonly version = signal(0);

  constructor() {
    effect(() => {
      const k = this.key();
      this.detail.set(null);
      this.api.game(k).then(d => this.detail.set(d)).catch(e => this.error.set(e.message));
    });
  }
}
