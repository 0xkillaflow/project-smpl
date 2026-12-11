import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api.service';
import { AdminWord, AsrModel, GameSettings } from '../../core/models';
import { WordPicture } from '../../shared/word-picture';
import { AdminTts } from './admin-tts';

/** Модели Whisper: размер скачивания примерный (q8), чтобы админ понимал цену выбора для учеников. */
const ASR_MODELS: { key: AsrModel; title: string; note: string }[] = [
  { key: 'tiny.en', title: 'Маленькая (tiny)', note: '≈40 МБ · быстро даже на слабых ноутбуках, чаще ошибается' },
  { key: 'base.en', title: 'Средняя (base)', note: '≈80 МБ · баланс скорости и точности' },
  { key: 'small.en', title: 'Большая (small)', note: '≈250 МБ · точнее всех, но медленнее без видеокарты' },
];

const POS = ['noun', 'verb', 'adjective', 'adverb', 'number', 'ordinal', 'other'];
const LEVELS = ['A1', 'A2', 'B1', 'B2'];
const PAGE = 50;

/** Форма редактирования: альтернативы редактируются строкой через запятую. */
interface Draft { id?: number; en: string; pos: string; level: string; ru: string; alts: string; picture: string; isEnabled: boolean }

/**
 * Админка игр: общие настройки (жизни, модель распознавания, скорость, строгость)
 * и база слов, на которой играют все игры.
 */
@Component({
  selector: 'app-admin-games',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, WordPicture, AdminTts],
  template: `
    @if (s(); as s) {
      <form class="card form" (ngSubmit)="saveSettings()">
        <h2>Настройки игр</h2>
        <div class="grid">
          <div class="field">
            <label for="lives">Жизней в партии</label>
            <select id="lives" class="input" name="lives" [(ngModel)]="s.lives">
              @for (n of [1, 2, 3, 4, 5, 6, 7, 8, 9]; track n) { <option [ngValue]="n">{{ n }}</option> }
            </select>
            <span class="faint small">Жизнь сгорает, если слово упало, а его не назвали.</span>
          </div>
          <div class="field">
            <label for="speed">Скорость падения: ×{{ s.speed }}</label>
            <input id="speed" type="range" name="speed" min="0.5" max="2" step="0.1" [(ngModel)]="s.speed" />
            <span class="faint small">Множитель к нарастающей сложности: меньше 1 — спокойнее для новичков.</span>
          </div>
          <div class="field">
            <label for="tol">Строгость произношения</label>
            <select id="tol" class="input" name="tol" [(ngModel)]="s.tolerance">
              <option value="lenient">Мягкая — прощает 1–2 буквы</option>
              <option value="normal">Обычная</option>
              <option value="strict">Строгая — только точное слово</option>
            </select>
            <span class="faint small">Распознавание путает близкие слова — мягкость компенсирует это.</span>
          </div>
        </div>

        <fieldset class="models">
          <legend class="label">Модель распознавания речи (Whisper, работает в браузере ученика)</legend>
          @for (m of models; track m.key) {
            <label class="model" [class.on]="s.asrModel === m.key">
              <input type="radio" name="asr" [value]="m.key" [(ngModel)]="s.asrModel" />
              <span><b>{{ m.title }}</b><span class="small faint">{{ m.note }}</span></span>
            </label>
          }
          <span class="faint small">Модель скачивается один раз и кэшируется браузером. Звук никуда не отправляется.</span>
        </fieldset>

        @if (settingsMsg()) { <div class="alert small" [class.good]="settingsOk()" [class.bad]="!settingsOk()">{{ settingsMsg() }}</div> }
        <div class="row"><button class="btn primary" type="submit" [disabled]="savingSettings()">Сохранить</button></div>
      </form>
    } @else { <div class="center"><span class="spinner"></span></div> }

    <!-- Озвучка слов (Kokoro-82M) — свой блок со своим «Сохранить»: она хранится отдельно от настроек игр. -->
    <app-admin-tts />

    <section class="card words">
      <div class="head">
        <h2>Слова <span class="faint small">{{ total() }}</span></h2>
        <button class="btn" (click)="edit(null)">+ слово</button>
      </div>
      <p class="muted small">База — Oxford 3000 с переводами. Слова с одинаковым русским переводом засчитываются друг за друга
        (так «машина» принимает и car, и machine). Картинка — SVG 100×100, её видят в «Словобое» в режиме «с картинками».</p>

      <div class="filters">
        <input class="input" placeholder="поиск по-английски или по-русски" [ngModel]="q()" (ngModelChange)="search($event)" />
        <select class="input" [ngModel]="level()" (ngModelChange)="level.set($event); reload()">
          <option value="">все уровни</option>
          @for (l of levels; track l) { <option [value]="l">{{ l }}</option> }
        </select>
        <select class="input" [ngModel]="pic()" (ngModelChange)="pic.set($event); reload()">
          <option value="">с картинкой и без</option>
          <option value="yes">с картинкой</option>
          <option value="no">без картинки</option>
        </select>
      </div>

      @if (draft(); as d) {
        <form class="card alt editor rise" (ngSubmit)="saveWord()">
          <h3>{{ d.id ? 'Слово #' + d.id : 'Новое слово' }}</h3>
          <div class="ed-grid">
            <div class="fields">
              <div class="grid">
                <div class="field"><label for="w-en">Английское</label><input id="w-en" class="input" name="en" [(ngModel)]="d.en" required /></div>
                <div class="field"><label for="w-ru">Перевод</label><input id="w-ru" class="input" name="ru" [(ngModel)]="d.ru" required /></div>
                <div class="field"><label for="w-pos">Часть речи</label>
                  <select id="w-pos" class="input" name="pos" [(ngModel)]="d.pos">@for (p of pos; track p) { <option [value]="p">{{ p }}</option> }</select>
                </div>
                <div class="field"><label for="w-lvl">Уровень</label>
                  <select id="w-lvl" class="input" name="lvl" [(ngModel)]="d.level">
                    <option value="">—</option>@for (l of levels; track l) { <option [value]="l">{{ l }}</option> }
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="w-alts">Тоже засчитывать</label>
                <input id="w-alts" class="input" name="alts" [(ngModel)]="d.alts" placeholder="через запятую: grey, gray" />
                <span class="faint small">Другие написания и синонимы, которые игрок может назвать вместо основного слова.</span>
              </div>
              <label class="check"><input type="checkbox" name="on" [(ngModel)]="d.isEnabled" /> Участвует в играх</label>
            </div>
            <div class="field pic">
              <label for="w-pic">Картинка (внутренность SVG, viewBox 0 0 100 100)</label>
              <div class="pic-row">
                <textarea id="w-pic" class="input mono" name="pic" rows="9" [(ngModel)]="d.picture"
                          placeholder='<circle cx="50" cy="50" r="30" fill="#ffd166"/>'></textarea>
                <div class="preview">
                  @if (d.picture.trim()) { <app-word-picture [svg]="d.picture" [size]="110" [alt]="d.en" /> }
                  @else { <span class="faint small">нет картинки</span> }
                </div>
              </div>
              <span class="faint small">Контур и «дрожание» линий добавляются сами. Скрипты и ссылки запрещены.</span>
            </div>
          </div>
          @if (wordMsg()) { <div class="alert bad small">{{ wordMsg() }}</div> }
          <div class="row">
            <button class="btn primary" type="submit" [disabled]="savingWord()">Сохранить</button>
            <button class="btn" type="button" (click)="draft.set(null)">Отмена</button>
            @if (d.id) {
              <span class="spacer"></span>
              <button class="btn danger" type="button" (click)="remove(d.id)">Удалить</button>
            }
          </div>
        </form>
      }
      @if (notice()) { <div class="alert good small">{{ notice() }}</div> }

      <div class="table-wrap">
        <table class="table">
          <thead><tr><th></th><th>Слово</th><th>Перевод</th><th>Ур.</th><th title="сбито / упущено во всех партиях">В играх</th><th></th></tr></thead>
          <tbody>
            @for (w of items(); track w.id) {
              <tr [class.off]="!w.isEnabled">
                <td class="thumb">@if (w.picture) { <app-word-picture [svg]="w.picture" [size]="36" [alt]="w.en" /> }</td>
                <td><b>{{ w.en }}</b><span class="faint small pos">{{ w.pos }}</span>
                  @if (w.alts.length) { <div class="small faint">+ {{ w.alts.join(', ') }}</div> }
                </td>
                <td>{{ w.ru }}</td>
                <td>{{ w.level || '—' }}</td>
                <td class="small">@if (w.hits + w.misses) { <i class="ok">{{ w.hits }}</i> / <i class="bad">{{ w.misses }}</i> } @else { <span class="faint">—</span> }</td>
                <td class="actions">
                  <button class="btn small" (click)="edit(w)">изменить</button>
                  <button class="btn small" (click)="toggle(w)">{{ w.isEnabled ? 'выключить' : 'включить' }}</button>
                </td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="faint">Ничего не нашлось.</td></tr>
            }
          </tbody>
        </table>
      </div>
      @if (total() > PAGE) {
        <div class="row pager">
          <button class="btn small" [disabled]="offset() === 0" (click)="page(-1)">← назад</button>
          <span class="small">{{ offset() + 1 }}–{{ min(offset() + PAGE, total()) }} из {{ total() }}</span>
          <button class="btn small" [disabled]="offset() + PAGE >= total()" (click)="page(1)">дальше →</button>
        </div>
      }
    </section>
  `,
  styles: `
    .form { display: flex; flex-direction: column; gap: 16px; max-width: 980px; margin-bottom: 22px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
    input[type=range] { accent-color: var(--teal); }
    .models { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
    .model { display: flex; gap: 10px; align-items: center; padding: 8px 12px; border: 2px solid var(--line); border-radius: 14px 10px 16px 12px; cursor: pointer; }
    .model.on { background: color-mix(in srgb, var(--marker) 40%, transparent); }
    .model > span { display: flex; flex-direction: column; }
    .model input { accent-color: var(--teal); width: 18px; height: 18px; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .head h2 { margin: 0; }
    .filters { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr); gap: 10px; margin: 12px 0; }
    .editor { margin: 14px 0; display: flex; flex-direction: column; gap: 12px; }
    .editor h3 { margin: 0; }
    .ed-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; }
    .fields { display: flex; flex-direction: column; gap: 12px; }
    .pic-row { display: flex; gap: 10px; align-items: flex-start; }
    .pic-row textarea { flex: 1; }
    .preview { flex: none; width: 124px; height: 124px; display: grid; place-items: center; border: 2px dashed var(--line); border-radius: 14px; background: #fffdf6; }
    .mono { font-family: ui-monospace, Menlo, monospace; font-size: .8rem; }
    .spacer { flex: 1; }
    .thumb { width: 44px; }
    .pos { margin-left: 6px; } // Angular схлопывает пробел между тегами — отступ задаём явно
    tr.off td { opacity: .5; }
    .ok { color: var(--good); font-style: normal; font-weight: 800; }
    .bad { color: var(--bad); font-style: normal; font-weight: 800; }
    .actions { white-space: nowrap; text-align: right; }
    .pager { justify-content: center; margin-top: 12px; }
    @media (max-width: 760px) {
      .filters, .ed-grid { grid-template-columns: minmax(0, 1fr); }
    }
  `,
})
export class AdminGames {
  private api = inject(Api);
  private host = inject(ElementRef<HTMLElement>);
  private injector = inject(Injector);
  protected readonly models = ASR_MODELS;
  protected readonly pos = POS;
  protected readonly levels = LEVELS;
  protected readonly PAGE = PAGE;
  protected readonly min = Math.min;

  readonly s = signal<GameSettings | null>(null);
  readonly savingSettings = signal(false);
  readonly settingsMsg = signal('');
  readonly settingsOk = signal(false);

  readonly q = signal('');
  readonly level = signal('');
  readonly pic = signal('');
  readonly offset = signal(0);
  readonly total = signal(0);
  readonly items = signal<AdminWord[]>([]);
  readonly draft = signal<Draft | null>(null);
  readonly savingWord = signal(false);
  readonly wordMsg = signal('');
  readonly notice = signal('');

  private searchTimer?: ReturnType<typeof setTimeout>;
  /** Номер последнего запроса: ответ на устаревший поиск не должен затереть свежий. */
  private seq = 0;

  constructor() {
    this.api.gameSettings().then(s => this.s.set(s));
    this.load();
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  async saveSettings() {
    const s = this.s();
    if (!s) return;
    this.savingSettings.set(true);
    try {
      // range отдаёт строку — приводим, иначе сервер не распарсит float.
      const saved = await this.api.saveGameSettings({ ...s, lives: +s.lives, speed: +s.speed });
      this.s.set(saved);
      this.settingsOk.set(true);
      this.settingsMsg.set('Сохранено. Ученики получат новые настройки при следующем открытии игры.');
    } catch (e) {
      this.settingsOk.set(false);
      this.settingsMsg.set(e instanceof Error ? e.message : 'Не удалось сохранить');
    } finally {
      this.savingSettings.set(false);
    }
  }

  // ---- список слов ------------------------------------------------------------------

  /** Поиск с небольшой задержкой, чтобы не дёргать сервер на каждую букву. */
  search(v: string) {
    this.q.set(v);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.reload(), 250);
  }

  reload() { this.offset.set(0); this.load(); }

  page(dir: number) {
    this.offset.set(Math.max(0, this.offset() + dir * PAGE));
    this.load();
  }

  private async load() {
    const n = ++this.seq;
    const r = await this.api.adminWords({ q: this.q(), level: this.level(), picture: this.pic(), offset: this.offset(), limit: PAGE });
    if (n !== this.seq) return;
    this.items.set(r.items);
    this.total.set(r.total);
  }

  // ---- редактирование ------------------------------------------------------------------

  edit(w: AdminWord | null) {
    this.wordMsg.set('');
    this.notice.set('');
    this.draft.set(w
      ? { id: w.id, en: w.en, pos: w.pos, level: w.level, ru: w.ru, alts: w.alts.join(', '), picture: w.picture, isEnabled: w.isEnabled }
      : { en: '', pos: 'noun', level: '', ru: '', alts: '', picture: '', isEnabled: true });
    // Редактор стоит над таблицей: если нажали «изменить» внизу списка, он окажется
    // за краем экрана — прокручиваем к нему после отрисовки.
    afterNextRender(() => this.host.nativeElement.querySelector('.editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      { injector: this.injector });
  }

  async saveWord() {
    const d = this.draft();
    if (!d) return;
    const body: Partial<AdminWord> = {
      en: d.en, pos: d.pos, level: d.level, ru: d.ru, picture: d.picture, isEnabled: d.isEnabled,
      alts: d.alts.split(',').map(a => a.trim()).filter(Boolean),
    };
    this.savingWord.set(true);
    this.wordMsg.set('');
    try {
      if (d.id) await this.api.updateWord(d.id, body);
      else await this.api.createWord(body);
      this.draft.set(null);
      this.notice.set(d.id ? `Слово «${d.en}» сохранено.` : `Слово «${d.en}» добавлено.`);
      await this.load();
    } catch (e) {
      this.wordMsg.set(e instanceof Error ? e.message : 'Не удалось сохранить');
    } finally {
      this.savingWord.set(false);
    }
  }

  async toggle(w: AdminWord) {
    await this.api.updateWord(w.id, { ...w, isEnabled: !w.isEnabled });
    this.items.update(list => list.map(x => (x.id === w.id ? { ...x, isEnabled: !x.isEnabled } : x)));
  }

  async remove(id: number) {
    if (!confirm('Удалить слово? Если по нему уже играли, оно будет только выключено, чтобы не потерять статистику.')) return;
    try {
      const r = await this.api.deleteWord(id);
      this.draft.set(null);
      this.notice.set(r.disabled ? 'По слову уже есть история игр — оно выключено, а не удалено.' : 'Слово удалено.');
      await this.load();
    } catch (e) {
      this.wordMsg.set(e instanceof Error ? e.message : 'Не удалось удалить');
    }
  }
}
