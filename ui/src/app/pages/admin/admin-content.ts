import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { PercentPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api.service';
import { AdminExercise, AdminTopic, Category } from '../../core/models';
import { MarkdownPipe } from '../../shared/markdown.pipe';

interface Draft {
  id: number | null;
  prompt: string;
  answers: string;
  types: Set<string>;
  note: string;
  isEnabled: boolean;
}

@Component({
  selector: 'app-admin-content',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, PercentPipe, MarkdownPipe],
  template: `
    <div class="row pick">
      @for (t of topics(); track t.id) {
        <button class="btn" [class.primary]="topic()?.id === t.id" (click)="select(t)">{{ t.emoji }} {{ t.title }}</button>
      }
    </div>

    @if (topic(); as t) {
      <section class="card">
        <h2>Тема</h2>
        <div class="grid">
          <div class="field"><label for="tt">Название</label><input id="tt" class="input" [(ngModel)]="t.title" /></div>
          <div class="field"><label for="ts">Подзаголовок</label><input id="ts" class="input" [(ngModel)]="t.subtitle" /></div>
          <div class="field small-f"><label for="te">Эмодзи</label><input id="te" class="input" [(ngModel)]="t.emoji" /></div>
        </div>
        <label class="check"><input type="checkbox" [(ngModel)]="t.isEnabled" /> Тема видна ученикам</label>
        <div class="row tabs-mini">
          <span class="label">Теория (Markdown)</span><span class="spacer"></span>
          <button class="btn small" [class.primary]="!preview()" (click)="preview.set(false)">редактор</button>
          <button class="btn small" [class.primary]="preview()" (click)="preview.set(true)">предпросмотр</button>
        </div>
        @if (preview()) {
          <div class="prose preview" [innerHTML]="t.theory | markdown"></div>
        } @else {
          <textarea class="input theory" [(ngModel)]="t.theory"></textarea>
        }
        <div class="row"><button class="btn primary" (click)="saveTopic(t)">Сохранить тему</button>@if (topicMsg()) { <span class="small good">{{ topicMsg() }}</span> }</div>
      </section>

      <section class="card alt">
        <div class="row"><h2>Упражнения <span class="faint">({{ exercises().length }})</span></h2><span class="spacer"></span>
          <input class="input search" placeholder="поиск…" [ngModel]="q()" (ngModelChange)="q.set($event)" />
          <button class="btn primary" (click)="edit(null)">+ добавить</button>
        </div>

        @if (draft(); as d) {
          <div class="editor rise">
            <div class="field"><label>Задание (на русском)</label><input class="input" [(ngModel)]="d.prompt" /></div>
            <div class="field"><label>Эталонные ответы — по одному в строке</label><textarea class="input" rows="5" [(ngModel)]="d.answers"></textarea></div>
            <div class="field"><label>Допустимые типы (первый — основной для статистики)</label>
              <div class="row">
                @for (c of categories; track c.key) {
                  <label class="check small"><input type="checkbox" [checked]="d.types.has(c.key)" (change)="toggleType(d, c.key)" /> {{ c.emoji }} {{ c.label }}</label>
                }
              </div>
            </div>
            <div class="field"><label>Подсказка после ответа (необязательно)</label><input class="input" [(ngModel)]="d.note" /></div>
            <label class="check"><input type="checkbox" [(ngModel)]="d.isEnabled" /> активно</label>
            @if (exMsg()) { <div class="alert bad small">{{ exMsg() }}</div> }
            <div class="row"><button class="btn primary" (click)="saveDraft(d)">Сохранить</button><button class="btn ghost" (click)="draft.set(null)">Отмена</button></div>
          </div>
        }

        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>#</th><th>Задание</th><th>Эталоны</th><th>Тип</th><th>Статистика</th><th></th></tr></thead>
            <tbody>
              @for (e of filtered(); track e.id) {
                <tr [class.off]="!e.isEnabled">
                  <td class="faint">{{ e.id }}</td>
                  <td>{{ e.prompt }}</td>
                  <td class="small">{{ e.answers[0] }} @if (e.answers.length > 1) { <span class="faint">+{{ e.answers.length - 1 }}</span> }</td>
                  <td class="small">{{ typeNames(e.meta.types) }}</td>
                  <td class="small">{{ e.attempts }} @if (e.accuracy !== null) { · {{ e.accuracy | percent: '1.0-0' }} }</td>
                  <td class="acts"><button class="btn small" (click)="edit(e)">✎</button><button class="btn small danger" (click)="remove(e)">✕</button></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 22px; }
    .pick { gap: 8px; }
    .grid { display: grid; grid-template-columns: 2fr 3fr 90px; gap: 12px; margin-bottom: 12px; }
    .tabs-mini { margin: 14px 0 6px; }
    .theory { min-height: 360px; font-family: ui-monospace, Menlo, monospace; font-size: .86rem; }
    .preview { max-height: 480px; overflow: auto; border: 1.5px dashed var(--line); border-radius: 12px; padding: 14px 18px; }
    .search { width: 200px; }
    .editor { display: flex; flex-direction: column; gap: 12px; padding: 16px; margin: 12px 0 18px; border: 2px dashed var(--line); border-radius: 14px; background: var(--paper-2); }
    .acts { white-space: nowrap; }
    .acts .btn + .btn { margin-left: 4px; }
    tr.off td { opacity: .45; }
    .good { color: var(--good); }
    @media (max-width: 700px) { .grid { grid-template-columns: 1fr; } }
  `,
})
export class AdminContent {
  private api = inject(Api);
  readonly topics = signal<AdminTopic[]>([]);
  readonly topic = signal<AdminTopic | null>(null);
  readonly exercises = signal<AdminExercise[]>([]);
  readonly draft = signal<Draft | null>(null);
  readonly preview = signal(false);
  readonly topicMsg = signal('');
  readonly exMsg = signal('');
  readonly q = signal('');
  categories: Category[] = [];

  readonly filtered = computed(() => {
    const q = this.q().trim().toLowerCase();
    if (!q) return this.exercises();
    return this.exercises().filter(e => e.prompt.toLowerCase().includes(q) || e.answers.some(a => a.toLowerCase().includes(q)));
  });

  constructor() {
    this.api.adminTopics().then(t => {
      this.topics.set(t);
      if (t.length) this.select(t[0]);
    });
  }

  async select(t: AdminTopic) {
    this.topic.set({ ...t });
    this.draft.set(null);
    const [ex, detail] = await Promise.all([this.api.exercises(t.id), this.api.topic(t.slug).catch(() => null)]);
    this.exercises.set(ex);
    this.categories = detail?.trainer.categories ?? [];
  }

  typeNames(keys?: string[]) {
    return (keys ?? []).map(k => this.categories.find(c => c.key === k)?.label ?? k).join(', ');
  }

  async saveTopic(t: AdminTopic) {
    await this.api.updateTopic(t.id, { title: t.title, subtitle: t.subtitle, emoji: t.emoji, theory: t.theory, isEnabled: t.isEnabled });
    this.topicMsg.set('сохранено ✓');
    setTimeout(() => this.topicMsg.set(''), 2000);
  }

  edit(e: AdminExercise | null) {
    this.exMsg.set('');
    this.draft.set(e
      ? { id: e.id, prompt: e.prompt, answers: e.answers.join('\n'), types: new Set(e.meta.types ?? []), note: e.meta.note ?? '', isEnabled: e.isEnabled }
      : { id: null, prompt: '', answers: '', types: new Set(), note: '', isEnabled: true });
  }

  toggleType(d: Draft, key: string) {
    d.types.has(key) ? d.types.delete(key) : d.types.add(key);
  }

  async saveDraft(d: Draft) {
    const answers = d.answers.split('\n').map(s => s.trim()).filter(Boolean);
    // keep the original order of types (first = primary)
    const types = this.categories.map(c => c.key).filter(k => d.types.has(k));
    const meta = { types, note: d.note.trim() || undefined };
    if (!types.length) { this.exMsg.set('Выберите хотя бы один тип'); return; }
    try {
      const t = this.topic()!;
      if (d.id) await this.api.updateExercise(d.id, { prompt: d.prompt, answers, meta, isEnabled: d.isEnabled });
      else await this.api.createExercise(t.id, { prompt: d.prompt, answers, meta });
      this.draft.set(null);
      this.exercises.set(await this.api.exercises(t.id));
    } catch (e) {
      this.exMsg.set((e as Error).message);
    }
  }

  async remove(e: AdminExercise) {
    if (!confirm(`Удалить «${e.prompt}»? Если по нему есть ответы, оно будет только отключено.`)) return;
    await this.api.deleteExercise(e.id);
    this.exercises.set(await this.api.exercises(this.topic()!.id));
  }
}
