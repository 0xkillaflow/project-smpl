import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal, viewChild, afterNextRender } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api.service';
import { NextExercise, SubmitResult, TrainerInfo } from '../../core/models';
import { ScoreBadge } from '../../shared/score-badge';
import { Doodle } from '../../shared/doodle';
import { wordDiff } from '../../shared/diff';

type Phase = 'loading' | 'answering' | 'checking' | 'result' | 'error';

const SOURCE_LABEL: Record<string, string> = {
  reference: 'совпало с эталоном',
  llm: 'проверено нейросетью',
  cache: 'проверено нейросетью (кэш)',
  heuristic: 'приблизительная оценка',
  skip: 'пропущено',
};

/**
 * "Translate the Russian question and name its type" trainer.
 * Infinite loop: prompt → answer + type → feedback → next.
 */
@Component({
  selector: 'app-question-trainer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ScoreBadge, Doodle],
  templateUrl: './question-trainer.html',
  styleUrl: './question-trainer.scss',
  host: { '(document:keydown)': 'onKey($event)' },
})
export class QuestionTrainer {
  private api = inject(Api);

  readonly slug = input.required<string>();
  readonly trainer = input.required<TrainerInfo>();
  /** Fires after every attempt so the stats block can refresh. */
  readonly answered = output<SubmitResult>();

  readonly phase = signal<Phase>('loading');
  readonly exercise = signal<NextExercise | null>(null);
  readonly selected = signal<string>('');
  readonly result = signal<SubmitResult | null>(null);
  readonly error = signal('');
  readonly hint = signal('');
  readonly showRefs = signal(false);
  readonly count = signal(0);
  answer = '';
  private startedAt = 0;

  private input = viewChild<ElementRef<HTMLTextAreaElement>>('answerInput');
  private nextBtn = viewChild<ElementRef<HTMLButtonElement>>('nextBtn');

  readonly ev = computed(() => this.result()?.evaluation ?? null);
  readonly diff = computed(() => {
    const r = this.result();
    if (!r || r.skipped || !r.evaluation.corrected) return null;
    const d = wordDiff(this.lastAnswer, r.evaluation.corrected);
    return d.some(t => t.kind !== 'same') ? d : null;
  });
  readonly otherRefs = computed(() => {
    const e = this.ev();
    if (!e) return [];
    return e.references.filter(r => r !== e.corrected);
  });
  readonly verdict = computed(() => {
    const e = this.ev();
    if (!e) return null;
    if (this.result()!.skipped) return { title: 'Пропущено', tone: 'mid', doodle: 'arrow' as const };
    if (e.isCorrect) return { title: e.score >= 10 ? 'Идеально!' : 'Верно!', tone: 'good', doodle: 'star' as const };
    if (e.answerOk) return { title: 'Перевод верный, а тип — нет', tone: 'mid', doodle: 'bulb' as const };
    if (e.choiceCorrect) return { title: 'Тип верный, перевод — подтянуть', tone: 'mid', doodle: 'pencil' as const };
    return { title: 'Пока мимо — разберём', tone: 'bad', doodle: 'pencil' as const };
  });

  private lastAnswer = '';

  constructor() {
    afterNextRender(() => this.load());
  }

  sourceLabel(s: string) {
    return SOURCE_LABEL[s] ?? s;
  }

  cat(key: string) {
    return this.trainer().categories.find(c => c.key === key);
  }

  catNames(keys: string[]) {
    return keys.map(k => { const c = this.cat(k); return c ? `${c.emoji} ${c.label}` : k; }).join(' / ');
  }

  skillLabel(key: string) {
    return this.trainer().skills.find(s => s.key === key)?.label ?? key;
  }

  async load() {
    this.phase.set('loading');
    this.error.set('');
    try {
      const prev = this.exercise()?.id;
      const ex = await this.api.next(this.slug(), prev);
      this.exercise.set(ex);
      this.answer = '';
      this.selected.set('');
      this.result.set(null);
      this.hint.set('');
      this.showRefs.set(false);
      this.phase.set('answering');
      this.startedAt = performance.now();
      // after the new sentence renders: shrink the field back to 2 lines and focus it
      queueMicrotask(() => setTimeout(() => { this.autosize(); this.input()?.nativeElement.focus(); }, 0));
    } catch (e) {
      this.error.set((e as Error).message);
      this.phase.set('error');
    }
  }

  /**
   * Grows the answer field with its text (up to the CSS max-height, then it scrolls).
   * Keeps every line on a ruled line instead of text scrolling over static rules.
   */
  autosize() {
    const el = this.input()?.nativeElement;
    if (!el) return;
    el.style.height = 'auto';
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = el.scrollHeight + borders + 'px';
  }

  pick(key: string) {
    if (this.phase() !== 'answering') return;
    this.selected.set(this.selected() === key ? '' : key);
    this.hint.set('');
  }

  async check() {
    const ex = this.exercise();
    if (!ex || this.phase() !== 'answering') return;
    if (!this.answer.trim()) {
      this.hint.set('Напиши перевод ✍️');
      this.input()?.nativeElement.focus();
      return;
    }
    if (!this.selected()) {
      this.hint.set(`Выбери ${this.trainer().choiceLabel.toLowerCase()} (Alt+1…7 или клик)`);
      return;
    }
    await this.send({ exerciseId: ex.id, answer: this.answer, selected: this.selected(), durationMs: Math.round(performance.now() - this.startedAt) });
  }

  async skip() {
    const ex = this.exercise();
    if (!ex || this.phase() !== 'answering') return;
    await this.send({ exerciseId: ex.id, skipped: true, durationMs: Math.round(performance.now() - this.startedAt) });
  }

  private async send(body: Parameters<Api['submit']>[1]) {
    this.phase.set('checking');
    this.lastAnswer = body.answer ?? '';
    try {
      const r = await this.api.submit(this.slug(), body);
      this.result.set(r);
      this.count.update(c => c + 1);
      this.phase.set('result');
      this.answered.emit(r);
      setTimeout(() => this.nextBtn()?.nativeElement.focus(), 0);
    } catch (e) {
      this.hint.set((e as Error).message);
      this.phase.set('answering');
    }
  }

  onKey(e: KeyboardEvent) {
    const phase = this.phase();
    const inField = (e.target as HTMLElement)?.tagName === 'TEXTAREA' || (e.target as HTMLElement)?.tagName === 'INPUT';
    if (phase === 'answering') {
      const m = /^Digit([1-9])$/.exec(e.code);
      if (m && (e.altKey || !inField)) {
        const c = this.trainer().categories[Number(m[1]) - 1];
        if (c) { e.preventDefault(); this.pick(c.key); }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && inField) { e.preventDefault(); this.check(); return; }
      if (e.key === 'Escape') { e.preventDefault(); this.skip(); }
    } else if (phase === 'result' && e.key === 'Enter' && (e.target as HTMLElement)?.tagName !== 'BUTTON') {
      e.preventDefault();
      this.load();
    }
  }
}
