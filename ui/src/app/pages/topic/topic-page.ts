import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api.service';
import { HistoryItem, TopicDetail, TopicStats } from '../../core/models';
import { MarkdownPipe } from '../../shared/markdown.pipe';
import { StatsPanel } from '../../shared/stats-panel';
import { Doodle } from '../../shared/doodle';
import { QuestionTrainer } from '../../trainers/questions/question-trainer';

type Tab = 'practice' | 'theory' | 'history';
const TAB_KEY = 'inkling.topicTab';

/**
 * Topic page: Theory / Practice / History tabs. The trainer component is picked
 * by topic.trainerKind; the stats block next to it is generic.
 */
@Component({
  selector: 'app-topic-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [QuestionTrainer, StatsPanel, MarkdownPipe, DatePipe, RouterLink, Doodle],
  template: `
    <div class="page">
      @if (error()) { <div class="alert bad">{{ error() }}</div> }
      @if (detail(); as d) {
        <div class="crumbs small"><a routerLink="/">Темы</a> <span class="faint">/</span></div>
        <header class="row head">
          <span class="emoji">{{ d.topic.emoji }}</span>
          <div>
            <h1><span class="marker">{{ d.topic.title }}</span></h1>
            <p class="muted sub">{{ d.topic.subtitle }}</p>
          </div>
        </header>

        <nav class="tabs" role="tablist">
          <button class="tab" role="tab" [class.active]="tab() === 'practice'" (click)="setTab('practice')"><app-doodle name="pencil" [size]="22" /> Практика</button>
          <button class="tab" role="tab" [class.active]="tab() === 'theory'" (click)="setTab('theory')"><app-doodle name="book" [size]="22" /> Теория</button>
          <button class="tab" role="tab" [class.active]="tab() === 'history'" (click)="setTab('history')"><app-doodle name="chat" [size]="22" /> История</button>
        </nav>

        <!-- practice stays mounted so switching to theory and back keeps the current sentence -->
        <div class="grid-2" [hidden]="tab() !== 'practice'">
          <div>
            @switch (d.topic.trainerKind) {
              @case ('question_translation') {
                <app-question-trainer [slug]="slug()" [trainer]="d.trainer" (answered)="refreshStats()" />
              }
              @default { <div class="alert">Этот тип тренажёра пока не поддерживается интерфейсом.</div> }
            }
          </div>
          <aside class="side"><app-stats-panel [stats]="stats()" [trainer]="d.trainer" /></aside>
        </div>

        @if (tab() === 'theory') {
          <article class="card prose theory rise" [innerHTML]="d.theory | markdown"></article>
          <div class="center go"><button class="btn primary" (click)="setTab('practice')">К практике <app-doodle name="arrow" [size]="20" /></button></div>
        }

        @if (tab() === 'history') {
          <section class="card rise">
            @if (history().length === 0) {
              <p class="muted center">Здесь появятся твои ответы.</p>
            } @else {
              <div class="table-wrap">
                <table class="table">
                  <thead><tr><th>Фраза</th><th>Твой ответ</th><th>Тип</th><th>Оценка</th><th>Когда</th></tr></thead>
                  <tbody>
                    @for (h of history(); track h.id) {
                      <tr>
                        <td>{{ h.prompt }}</td>
                        <td>
                          @if (h.skipped) { <span class="faint">пропущено</span> } @else { {{ h.answer }} }
                          @if (h.corrected && h.corrected !== h.answer) { <div class="small good">→ {{ h.corrected }}</div> }
                          @if (h.summary) { <div class="small muted">📌 {{ h.summary }}</div> }
                        </td>
                        <td class="nowrap">
                          @if (!h.skipped) { <span class="badge" [class.good]="h.choiceCorrect" [class.bad]="!h.choiceCorrect">{{ catLabel(h.selected) }}</span> }
                          @if (!h.choiceCorrect) { <div class="small faint">{{ catLabel(h.category) }}</div> }
                        </td>
                        <td>@if (h.score !== null) { <b class="score" [class.good]="h.isCorrect" [class.bad]="!h.isCorrect">{{ h.score }}</b> } @else { — }</td>
                        <td class="small faint nowrap">{{ h.createdAt | date: 'd MMM, HH:mm' }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>
        }
      } @else if (!error()) {
        <div class="center"><span class="spinner"></span></div>
      }
    </div>
  `,
  styles: `
    .crumbs a { color: var(--ink-soft); text-decoration: none; font-weight: 700; }
    .head { gap: 16px; margin: 4px 0 18px; align-items: center; flex-wrap: nowrap; }
    .head h1 { margin: 0; }
    .emoji { font-size: 3rem; transform: rotate(-8deg); display: inline-block; }
    .sub { margin: 4px 0 0; }
    .side { position: sticky; top: 84px; }
    .theory { max-width: 920px; margin: 0 auto; padding: 30px 38px; }
    .go { margin-top: 24px; }
    .nowrap { white-space: nowrap; }
    .good { color: var(--good); }
    .bad { color: var(--bad); }
    .score { font-family: var(--font-hand); font-size: 1.6rem; }
    @media (max-width: 960px) { .side { position: static; } }
    @media (max-width: 560px) { .theory { padding: 20px 16px; } .emoji { font-size: 2.2rem; } }
  `,
})
export class TopicPage {
  private api = inject(Api);
  readonly slug = input.required<string>();

  readonly detail = signal<TopicDetail | null>(null);
  readonly stats = signal<TopicStats | null>(null);
  readonly history = signal<HistoryItem[]>([]);
  readonly error = signal('');
  readonly tab = signal<Tab>(this.savedTab());

  readonly cats = computed(() => new Map((this.detail()?.trainer.categories ?? []).map(c => [c.key, c])));

  constructor() {
    effect(() => {
      const slug = this.slug();
      this.detail.set(null);
      this.api.topic(slug).then(d => this.detail.set(d)).catch(e => this.error.set(e.message));
      this.refreshStats();
    });
  }

  setTab(t: Tab) {
    this.tab.set(t);
    try { sessionStorage.setItem(TAB_KEY, t); } catch { /* ignore */ }
    if (t === 'history') this.api.history(this.slug(), 100).then(h => this.history.set(h));
  }

  refreshStats() {
    this.api.stats(this.slug()).then(s => this.stats.set(s)).catch(() => {});
  }

  catLabel(key: string) {
    const c = this.cats().get(key);
    return c ? `${c.emoji} ${c.label}` : key || '—';
  }

  private savedTab(): Tab {
    try {
      const t = sessionStorage.getItem(TAB_KEY);
      if (t === 'theory') return t;
    } catch { /* ignore */ }
    return 'practice';
  }
}
