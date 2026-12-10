import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Api } from '../../core/api.service';
import { AdminOverview } from '../../core/models';
import { AdminUsers } from './admin-users';
import { AdminLlm } from './admin-llm';
import { AdminContent } from './admin-content';
import { AdminGames } from './admin-games';

type Tab = 'overview' | 'users' | 'llm' | 'content' | 'games';

@Component({
  selector: 'app-admin-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AdminUsers, AdminLlm, AdminContent, AdminGames, DecimalPipe],
  template: `
    <div class="page">
      <h1><span class="marker">Админка</span></h1>
      <nav class="tabs">
        <button class="tab" [class.active]="tab() === 'overview'" (click)="open('overview')">Обзор</button>
        <button class="tab" [class.active]="tab() === 'users'" (click)="open('users')">Пользователи</button>
        <button class="tab" [class.active]="tab() === 'llm'" (click)="open('llm')">OpenAI</button>
        <button class="tab" [class.active]="tab() === 'content'" (click)="open('content')">Темы и упражнения</button>
        <button class="tab" [class.active]="tab() === 'games'" (click)="open('games')">Игры</button>
      </nav>

      @switch (tab()) {
        @case ('overview') {
          @if (o(); as o) {
            @if (!o.llmReady) {
              <div class="alert warn-box">Нейросеть не настроена — ответы, не совпавшие с эталоном, оцениваются приблизительно.
                <button class="btn small" (click)="open('llm')">Настроить</button></div>
            }
            <div class="tiles">
              <div class="tile"><div class="v">{{ o.users }}</div><div class="k">пользователей</div></div>
              <div class="tile"><div class="v">{{ o.activeUsers7d }}</div><div class="k">активны за 7 дней</div></div>
              <div class="tile"><div class="v">{{ o.attempts }}</div><div class="k">ответов всего</div></div>
              <div class="tile"><div class="v">{{ o.attemptsToday }}</div><div class="k">ответов сегодня</div></div>
              <div class="tile"><div class="v">{{ o.referenceHits }}</div><div class="k">совпали с эталоном</div></div>
              <div class="tile"><div class="v">{{ o.llmCalls }}</div><div class="k">запросов к LLM</div></div>
              <div class="tile"><div class="v">{{ o.llmCalls24h }}</div><div class="k">LLM за 24 ч</div></div>
              <div class="tile"><div class="v">{{ o.llmErrors }}</div><div class="k">ошибок LLM</div></div>
              <div class="tile"><div class="v">{{ (o.promptTokens + o.completionTokens) / 1000 | number: '1.0-1' }}k</div><div class="k">токенов</div></div>
              <div class="tile"><div class="v">{{ o.avgLatencyMs / 1000 | number: '1.1-1' }}с</div><div class="k">среднее время LLM</div></div>
              <div class="tile"><div class="v">{{ o.cacheEntries }}</div><div class="k">ответов в кэше</div></div>
              <div class="tile"><div class="v">{{ o.cacheHits }}</div><div class="k">попаданий в кэш</div></div>
              <!-- Игры: сколько партий сыграно и сколько слов сбито голосом. -->
              <div class="tile"><div class="v">{{ o.gameSessions }}</div><div class="k">партий в играх</div></div>
              <div class="tile"><div class="v">{{ o.gameSessionsToday }}</div><div class="k">партий сегодня</div></div>
              <div class="tile"><div class="v">{{ o.gameHits }}</div><div class="k">слов сбито в играх</div></div>
            </div>
            <p class="muted small">Модель: <b>{{ o.model || '—' }}</b> · {{ o.llmReady ? 'включена' : 'не настроена' }}</p>
            @if (o.lastError) { <div class="alert bad small">Последняя ошибка LLM: {{ o.lastError }}</div> }
          } @else { <div class="center"><span class="spinner"></span></div> }
        }
        @case ('users') { <app-admin-users /> }
        @case ('llm') { <app-admin-llm /> }
        @case ('content') { <app-admin-content /> }
        @case ('games') { <app-admin-games /> }
      }
    </div>
  `,
  styles: `
    .tiles { margin-bottom: 16px; }
    .warn-box { display: flex; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 18px; flex-wrap: wrap; }
  `,
})
export class AdminPage {
  private api = inject(Api);
  readonly tab = signal<Tab>('overview');
  readonly o = signal<AdminOverview | null>(null);

  constructor() { this.loadOverview(); }

  open(t: Tab) {
    this.tab.set(t);
    if (t === 'overview') this.loadOverview();
  }

  private loadOverview() { this.api.overview().then(o => this.o.set(o)); }
}
