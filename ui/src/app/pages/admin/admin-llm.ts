import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api.service';
import { LlmSettings } from '../../core/models';

// Shown until the real list is loaded from the provider.
const FALLBACK_MODELS = ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'gpt-5-mini'];

@Component({
  selector: 'app-admin-llm',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    @if (s(); as s) {
      <form class="card form" (ngSubmit)="save()">
        <h2>Проверка ответов нейросетью</h2>
        <p class="muted small">
          Ответ сначала сравнивается с эталонами из базы. Если совпадения нет — он уходит в OpenAI-совместимый API
          (Chat Completions + JSON Schema). Одинаковые ответы кэшируются, повторно не оплачиваются.
        </p>

        <label class="check"><input type="checkbox" name="en" [(ngModel)]="s.enabled" /> Проверять нейросетью</label>

        <div class="field">
          <label for="key">API-ключ</label>
          <input id="key" class="input" type="password" name="key" [(ngModel)]="apiKey" autocomplete="off"
                 [placeholder]="s.apiKeySet ? 'сохранён: ' + s.apiKeyHint + ' (оставьте пустым, чтобы не менять)' : 'sk-…'" />
          @if (s.apiKeySet) { <label class="check small"><input type="checkbox" name="clr" [(ngModel)]="clearKey" /> удалить сохранённый ключ</label> }
        </div>

        <div class="grid">
          <!-- Model id is picked from the provider's real list (GET /models) so the admin
               does not have to guess exact names; free text stays possible for custom ids. -->
          <div class="field model-field">
            <label for="model">Модель</label>
            <div class="row nowrap">
              <!-- datalist filters by what is typed, so once the real list is loaded we show a plain
                   <select> with every model; "вписать" switches back to free text for custom ids -->
              @if (modelsLoaded() && !manualModel()) {
                <select id="model" class="input" name="model" [(ngModel)]="s.model">
                  @if (!models().includes(s.model)) { <option [value]="s.model">{{ s.model || '— выберите —' }}</option> }
                  @for (m of models(); track m) { <option [value]="m">{{ m }}</option> }
                </select>
              } @else {
                <input id="model" class="input" name="model" [(ngModel)]="s.model" list="models" placeholder="выберите или впишите" />
              }
              <button class="btn small" type="button" (click)="loadModels()" [disabled]="loadingModels()"
                      title="Запросить список моделей, доступных для этого ключа">
                @if (loadingModels()) { <span class="spinner sm"></span> } @else { ↻ }
              </button>
            </div>
            <datalist id="models">@for (m of models(); track m) { <option [value]="m"></option> }</datalist>
            <span class="faint small">
              @if (modelsLoaded()) {
                доступно {{ models().length }} моделей ·
                <button type="button" class="linkish" (click)="manualModel.set(!manualModel())">{{ manualModel() ? 'выбрать из списка' : 'вписать вручную' }}</button>
              }
              @else { ↻ — загрузить список моделей вашего ключа }
            </span>
          </div>
          <div class="field">
            <label for="base">Base URL</label>
            <input id="base" class="input" name="base" [(ngModel)]="s.baseUrl" placeholder="https://api.openai.com/v1" />
          </div>
          <div class="field">
            <label for="temp">Temperature</label>
            <input id="temp" class="input" name="temp" [(ngModel)]="s.temperature" placeholder="пусто = по умолчанию модели" />
          </div>
          <div class="field">
            <label for="to">Таймаут, сек</label>
            <input id="to" class="input" type="number" name="to" [(ngModel)]="s.timeoutSec" min="5" max="300" />
          </div>
          <div class="field">
            <label for="strict">Строгость оценки</label>
            <select id="strict" class="input" name="strict" [(ngModel)]="s.strictness">
              <option value="lenient">Мягкая — прощает мелочи</option>
              <option value="normal">Обычная</option>
              <option value="strict">Строгая — 10 только за «как носитель»</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label for="extra">Доп. параметры запроса (JSON)</label>
          <textarea id="extra" class="input mono" name="extra" rows="3" [(ngModel)]="s.extraJson" placeholder='{"reasoning_effort": "low"}'></textarea>
          <span class="faint small">Добавляются в тело запроса как есть. Для reasoning-моделей (gpt-5, o-серия) оставьте temperature пустым.</span>
        </div>

        @if (msg()) { <div class="alert small" [class.good]="ok()" [class.bad]="!ok()">{{ msg() }}</div> }

        <div class="row">
          <button class="btn primary" type="submit" [disabled]="busy()">Сохранить</button>
          <button class="btn" type="button" (click)="test()" [disabled]="busy()">
            @if (busy()) { <span class="spinner"></span> } Проверить соединение
          </button>
        </div>
      </form>
    } @else { <div class="center"><span class="spinner"></span></div> }
  `,
  styles: `
    .form { display: flex; flex-direction: column; gap: 16px; max-width: 860px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
    .linkish { appearance: none; border: 0; background: none; color: var(--blue); font: 700 .86rem var(--font-body); cursor: pointer; padding: 0; }
    .nowrap { flex-wrap: nowrap; gap: 6px; }
    .model-field { grid-column: span 2; }
    .spinner.sm { width: 14px; height: 14px; border-width: 2px; }
    @media (max-width: 560px) { .model-field { grid-column: auto; } }
    .mono { font-family: ui-monospace, Menlo, monospace; font-size: .9rem; min-height: 70px; }
  `,
})
export class AdminLlm {
  private api = inject(Api);
  readonly s = signal<LlmSettings | null>(null);
  readonly msg = signal('');
  readonly ok = signal(false);
  readonly busy = signal(false);
  readonly models = signal<string[]>(FALLBACK_MODELS);
  readonly modelsLoaded = signal(false);
  readonly loadingModels = signal(false);
  readonly manualModel = signal(false);
  apiKey = '';
  clearKey = false;

  constructor() {
    // load the model list right away when a key is already saved
    this.api.settings().then(s => { this.s.set(s); if (s.apiKeySet) this.loadModels(true); });
  }

  /** Fetches model ids available for the current key/base URL (typed key is used even if not saved yet). */
  async loadModels(silent = false) {
    this.loadingModels.set(true);
    try {
      const list = await this.api.listModels({ apiKey: this.apiKey, baseUrl: this.s()?.baseUrl });
      this.models.set(list.map(m => m.id));
      this.modelsLoaded.set(true);
    } catch (e) {
      if (!silent) { this.ok.set(false); this.msg.set('Не удалось получить список моделей: ' + (e as Error).message); }
    } finally {
      this.loadingModels.set(false);
    }
  }

  private body() {
    const s = this.s()!;
    return { ...s, apiKey: this.apiKey, clearApiKey: this.clearKey, timeoutSec: Number(s.timeoutSec) };
  }

  async save() {
    this.busy.set(true);
    try {
      this.s.set(await this.api.saveSettings(this.body()));
      this.apiKey = '';
      this.clearKey = false;
      this.ok.set(true);
      this.msg.set('Настройки сохранены');
    } catch (e) {
      this.ok.set(false);
      this.msg.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  async test() {
    this.busy.set(true);
    this.msg.set('');
    try {
      const r = await this.api.testSettings(this.body());
      this.ok.set(r.ok);
      this.msg.set(r.ok
        ? `Работает ✓ модель ${r.model}, ${r.latencyMs} мс, токенов ${r.promptTokens}+${r.completionTokens}`
        : `Ошибка: ${r.error}`);
    } catch (e) {
      this.ok.set(false);
      this.msg.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
