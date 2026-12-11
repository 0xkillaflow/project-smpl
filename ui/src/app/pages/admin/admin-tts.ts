import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api.service';
import { TtsSettings, TtsStatus } from '../../core/models';
import { TtsService } from '../../games/tts/tts.service';
import { KOKORO_MODEL, KOKORO_VOICES, KokoroVoice } from '../../games/tts/voices';

const GROUPS: { title: string; accent: 'us' | 'gb'; gender: 'f' | 'm' }[] = [
  { title: 'Американский · женские', accent: 'us', gender: 'f' },
  { title: 'Американский · мужские', accent: 'us', gender: 'm' },
  { title: 'Британский · женские', accent: 'gb', gender: 'f' },
  { title: 'Британский · мужские', accent: 'gb', gender: 'm' },
];

/**
 * Настройки озвучки слов (Kokoro-82M на сервере): голоса (пул + смешивание),
 * скорость, плюс скорость повтора и громкость для игры. Голос можно послушать
 * прямо здесь — с текущими, ещё не сохранёнными настройками. Сверху — состояние
 * сервера озвучки, его постоянного кэша и предозвучки словаря.
 */
@Component({
  selector: 'app-admin-tts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, DecimalPipe],
  template: `
    @if (d(); as d) {
      <form class="card form" (ngSubmit)="save()">
        <div class="head">
          <h2>Озвучка слов</h2>
          <span class="faint small">{{ model }}</span>
        </div>
        <p class="muted small">Слова в «Звёздном диктанте» читает нейросеть Kokoro-82M на сервере (контейнер Kokoro-FastAPI).
          Каждое слово синтезируется один раз для каждого голоса и скорости и хранится в постоянном кэше сервера;
          ученик получает готовый звук в несколько килобайт. Запасной вариант — встроенный голос браузера.</p>

        @if (st(); as st) {
          <div class="card alt server">
            <div class="srv-row">
              @if (st.available) { <span class="ok">● сервер озвучки работает</span> }
              @else { <span class="err">● сервер озвучки недоступен</span> }
              <span class="faint small">{{ st.url }}</span>
              @if (st.engine) { <span class="faint small">версия {{ st.engine }}</span> }
            </div>
            @if (!st.available && st.error) { <div class="small err">{{ st.error }}</div> }
            @if (cur(); as c) {
              <div class="small">В кэше: <b>{{ c.clips | number }}</b> клипов · {{ mb(c.bytes) }} МБ
                <span class="faint">· {{ st.cache.dir }}</span></div>
            }
            @if (st.prewarm.total) {
              <div class="small srv-row">
                <span class="bar"><i [style.width.%]="st.prewarm.done / st.prewarm.total * 100"></i></span>
                @if (st.prewarm.running) { Озвучиваю словарь заранее: }
                @else { Словарь озвучен: }
                {{ st.prewarm.done | number }} из {{ st.prewarm.total | number }}
                @if (st.prewarm.failed) { <span class="err">· ошибок {{ st.prewarm.failed }}</span> }
              </div>
              @if (st.prewarm.error) { <div class="small err">{{ st.prewarm.error }}</div> }
            }
            @if (stale().length) {
              <div class="small srv-row">
                <span class="faint">Клипы прежних версий движка: {{ staleClips() | number }} · {{ mb(staleBytes()) }} МБ — больше не используются.</span>
                <button type="button" class="btn small ghost" (click)="removeStale()" [disabled]="removing()">Удалить</button>
              </div>
            }
          </div>
        }

        <fieldset class="choice">
          <legend class="label">Движок</legend>
          <label class="opt" [class.on]="d.engine === 'kokoro'">
            <input type="radio" name="engine" value="kokoro" [(ngModel)]="d.engine" (ngModelChange)="touch()" />
            <span><b>Kokoro-82M</b><span class="small faint">естественный голос, одинаковый у всех; синтез на сервере</span></span>
          </label>
          <label class="opt" [class.on]="d.engine === 'browser'">
            <input type="radio" name="engine" value="browser" [(ngModel)]="d.engine" (ngModelChange)="touch()" />
            <span><b>Голос браузера</b><span class="small faint">Web Speech API: без загрузки, но качество зависит от устройства</span></span>
          </label>
        </fieldset>

        <div class="field">
          <span class="label">Голоса · выбрано {{ d.voices.length }}</span>
          <span class="faint small">Каждое слово читает случайный голос из выбранных — ухо привыкает к разным дикторам и акцентам.
            Оценка — качество голоса по карточке модели. ▶ — послушать.</span>
          <div class="groups">
            @for (g of groups; track g.title) {
              <div class="group">
                <h4>{{ g.title }}</h4>
                <div class="voices">
                  @for (v of byGroup(g.accent, g.gender); track v.id) {
                    <div class="voice" [class.on]="d.voices.includes(v.id)">
                      <label>
                        <input type="checkbox" [checked]="d.voices.includes(v.id)" (change)="toggleVoice(v.id)" />
                        {{ v.name }} <span class="grade" [attr.data-g]="v.grade[0]">{{ v.grade }}</span>
                      </label>
                      <button type="button" class="play" (click)="preview(v.id)" [attr.aria-label]="'Послушать ' + v.name">▶</button>
                    </div>
                  }
                </div>
              </div>
            }
          </div>
        </div>

        <div class="grid">
          <div class="field">
            <label for="tts-mix">Смешать с голосом</label>
            <select id="tts-mix" class="input" name="mix" [(ngModel)]="d.mixVoice" (ngModelChange)="touch()">
              <option value="">— без смешивания —</option>
              @for (v of voices; track v.id) { <option [value]="v.id">{{ v.name }} ({{ v.accent === 'us' ? 'US' : 'UK' }}, {{ v.grade }})</option> }
            </select>
            <span class="faint small">Стиль каждого голоса из пула смешивается с этим — получается новый тембр.</span>
          </div>
          @if (d.mixVoice) {
            <div class="field">
              <label for="tts-ratio">Доля второго голоса: {{ d.mixRatio * 100 | number: '1.0-0' }}%</label>
              <input id="tts-ratio" type="range" name="ratio" min="0.05" max="0.95" step="0.05" [(ngModel)]="d.mixRatio" (ngModelChange)="touch()" />
            </div>
          }
        </div>

        <div class="grid">
          <div class="field">
            <label for="tts-speed">Скорость речи: ×{{ d.speed | number: '1.2-2' }}</label>
            <input id="tts-speed" type="range" name="speed" min="0.5" max="2" step="0.05" [(ngModel)]="d.speed" (ngModelChange)="touch()" />
            <span class="faint small">Параметр speed модели: меньше 1 — медленнее и отчётливее.</span>
          </div>
          <div class="field">
            <label for="tts-rspeed">Скорость повтора (пробел): ×{{ d.repeatSpeed | number: '1.2-2' }}</label>
            <input id="tts-rspeed" type="range" name="rspeed" min="0.5" max="2" step="0.05" [(ngModel)]="d.repeatSpeed" (ngModelChange)="touch()" />
            <span class="faint small">Повтор медленнее — легче расслышать трудное слово.</span>
          </div>
          <div class="field">
            <label for="tts-vol">Громкость голоса: ×{{ d.volume | number: '1.1-1' }}</label>
            <input id="tts-vol" type="range" name="vol" min="0.2" max="2" step="0.1" [(ngModel)]="d.volume" (ngModelChange)="touch()" />
            <span class="faint small">Относительно игровых звуков; пока звучит слово, игра сама становится тише.</span>
          </div>
        </div>

        <div class="card alt test">
          <div class="test-row">
            <input class="input" name="sample" [(ngModel)]="sample" placeholder="слово или фраза по-английски" />
            <select class="input" name="sampleVoice" [(ngModel)]="sampleVoice">
              <option value="">случайный из выбранных</option>
              @for (v of voices; track v.id) { <option [value]="v.id">{{ v.name }}</option> }
            </select>
            <button type="button" class="btn" (click)="preview(sampleVoice)" [disabled]="!sample.trim()">▶ Озвучить</button>
          </div>
          <div class="small status">
            @if (previewError()) { <span class="err">Ошибка: {{ previewError() }}</span> }
            @else if (previewed()) {
              <span class="ok">● готово</span>
              @if (d.engine === 'browser') { голос браузера }
              @else { ответ сервера за {{ tts.lastMs() }} мс <span class="faint">(готовый клип — мгновенно, новый — синтез)</span> }
            }
            @else { <span class="faint">Новые слова и фразы озвучиваются на сервере и сразу попадают в кэш.</span> }
          </div>
        </div>

        @if (msg()) { <div class="alert small" [class.good]="ok()" [class.bad]="!ok()">{{ msg() }}</div> }
        <div class="row">
          <button class="btn primary" type="submit" [disabled]="saving() || !d.voices.length">Сохранить</button>
          @if (dirty()) { <span class="faint small">есть несохранённые изменения</span> }
        </div>
      </form>
    } @else { <div class="center"><span class="spinner"></span></div> }
  `,
  styles: `
    .form { display: flex; flex-direction: column; gap: 16px; max-width: 980px; margin-bottom: 22px; }
    .head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
    .head h2 { margin: 0; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
    input[type=range] { accent-color: var(--teal); }
    .choice { border: 0; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 8px; }
    .choice legend { margin-bottom: 6px; }
    .opt { display: flex; gap: 10px; align-items: center; padding: 8px 12px; border: 2px solid var(--line); border-radius: 14px 10px 16px 12px; cursor: pointer; }
    .opt.on { background: color-mix(in srgb, var(--marker) 40%, transparent); }
    .opt > span { display: flex; flex-direction: column; }
    .opt input { accent-color: var(--teal); width: 18px; height: 18px; }
    .groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); gap: 10px 18px; margin-top: 8px; }
    .group h4 { margin: 0 0 6px; font: 700 1.15rem var(--font-hand); }
    .voices { display: flex; flex-wrap: wrap; gap: 6px; }
    .voice { display: inline-flex; align-items: center; gap: 2px; border: 2px solid var(--line); border-radius: 12px 8px 13px 9px; padding: 2px 2px 2px 8px; }
    .voice.on { background: color-mix(in srgb, var(--teal) 22%, transparent); }
    .voice label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-weight: 700; font-size: .9rem; }
    .voice input { accent-color: var(--teal); }
    .grade { font: 800 .68rem var(--font-body); padding: 0 5px; border-radius: 6px; border: 1.5px solid var(--line); }
    .grade[data-g='A'] { background: var(--good-bg); }
    .grade[data-g='B'] { background: var(--warn-bg); }
    .grade[data-g='D'], .grade[data-g='F'] { opacity: .6; }
    .play { border: 0; background: none; cursor: pointer; font-size: .8rem; padding: 4px 6px; color: var(--ink); border-radius: 8px; }
    .play:hover { background: var(--paper-2); }
    .test { display: flex; flex-direction: column; gap: 8px; }
    .test-row { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto; gap: 8px; }
    .status { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-height: 22px; }
    .bar { display: inline-block; width: 160px; height: 10px; border: 2px solid var(--line); border-radius: 6px; overflow: hidden; }
    .bar i { display: block; height: 100%; background: var(--marker); }
    .ok { color: var(--good); font-weight: 800; }
    .err { color: var(--bad); }
    .server { display: flex; flex-direction: column; gap: 6px; }
    .srv-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .row { display: flex; gap: 12px; align-items: center; }
    @media (max-width: 760px) { .test-row { grid-template-columns: minmax(0, 1fr); } }
  `,
})
export class AdminTts {
  private api = inject(Api);
  protected readonly tts = inject(TtsService);
  protected readonly model = KOKORO_MODEL;
  protected readonly voices = KOKORO_VOICES;
  protected readonly groups = GROUPS;

  /** Черновик настроек. Сигнал хранит объект, который правит ngModel, — touch() сообщает об изменениях. */
  readonly d = signal<TtsSettings | null>(null);
  private readonly rev = signal(0);
  readonly saving = signal(false);
  readonly msg = signal('');
  readonly ok = signal(false);
  readonly dirty = signal(false);
  protected sample = 'Welcome aboard, captain!';
  protected sampleVoice = '';
  protected readonly previewed = signal(false);
  protected readonly previewError = signal('');

  /** Состояние сервера озвучки; обновляется, пока страница открыта (идёт предозвучка — видно прогресс). */
  protected readonly st = signal<TtsStatus | null>(null);
  protected readonly removing = signal(false);
  protected readonly cur = computed(() => {
    const st = this.st();
    return st?.cache.versions.find(v => v.engine === st.engine) ?? null;
  });
  protected readonly stale = computed(() => {
    const st = this.st();
    return st ? st.cache.versions.filter(v => v.engine !== st.engine) : [];
  });
  protected readonly staleClips = computed(() => this.stale().reduce((n, v) => n + v.clips, 0));
  protected readonly staleBytes = computed(() => this.stale().reduce((n, v) => n + v.bytes, 0));

  constructor() {
    this.api.ttsSettings().then(s => this.d.set(s));
    void this.refresh();
    // Часто опрашивать незачем: прогресс предозвучки и доступность сервера меняются медленно.
    const timer = setInterval(() => void this.refresh(), 4000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async refresh() {
    try {
      this.st.set(await this.api.ttsStatus());
    } catch { /* сеть моргнула — покажем при следующем опросе */ }
  }

  protected mb(bytes: number) { return (bytes / 1048576).toFixed(1); }

  protected async removeStale() {
    this.removing.set(true);
    try {
      this.st.set(await this.api.removeStaleTts());
    } catch (e) {
      this.ok.set(false);
      this.msg.set(e instanceof Error ? e.message : 'Не удалось удалить');
    } finally {
      this.removing.set(false);
    }
  }

  protected byGroup(accent: 'us' | 'gb', gender: 'f' | 'm'): KokoroVoice[] {
    return KOKORO_VOICES.filter(v => v.accent === accent && v.gender === gender);
  }

  protected touch() {
    this.rev.update(v => v + 1);
    this.dirty.set(true);
    this.msg.set('');
  }

  protected toggleVoice(id: string) {
    const d = this.d();
    if (!d) return;
    d.voices = d.voices.includes(id) ? d.voices.filter(v => v !== id) : [...d.voices, id];
    this.touch();
  }

  /** Послушать: с текущими (несохранёнными) настройками — сервер озвучит их так же, как сохранённые. */
  protected async preview(voice: string) {
    const d = this.d();
    if (!d) return;
    const draft = this.normalized(d);
    this.tts.unlock();
    this.tts.configure(draft, this.st()?.engine);
    const v = voice || (draft.voices.length ? draft.voices[Math.floor(Math.random() * draft.voices.length)] : 'af_heart');
    this.previewError.set('');
    try {
      await this.tts.say(this.sample.trim() || 'hello', v, draft.speed);
      this.previewed.set(true);
    } catch (e) {
      this.previewError.set(e instanceof Error ? e.message : 'Не удалось озвучить');
    }
  }

  async save() {
    const d = this.d();
    if (!d) return;
    this.saving.set(true);
    try {
      const saved = await this.api.saveTtsSettings(this.normalized(d));
      this.d.set(saved);
      this.dirty.set(false);
      this.ok.set(true);
      this.msg.set('Сохранено. Ученики получат новые настройки при следующем открытии игры; сервер в фоне озвучивает словарь новыми голосами.');
      void this.refresh();
    } catch (e) {
      this.ok.set(false);
      this.msg.set(e instanceof Error ? e.message : 'Не удалось сохранить');
    } finally {
      this.saving.set(false);
    }
  }

  /** range отдаёт строки — приводим к числам, иначе сервер не распарсит float. */
  private normalized(d: TtsSettings): TtsSettings {
    return { ...d, speed: +d.speed, repeatSpeed: +d.repeatSpeed, volume: +d.volume, mixRatio: +d.mixRatio, voices: [...d.voices] };
  }
}
