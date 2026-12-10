import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe, PercentPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api.service';
import { Auth } from '../../core/auth';
import { Profile } from '../../core/models';
import { Heatmap } from '../../shared/heatmap';
import { RadarChart, RadarAxis } from '../../shared/radar-chart';
import { Doodle } from '../../shared/doodle';

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

@Component({
  selector: 'app-profile-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Heatmap, RadarChart, DatePipe, DecimalPipe, PercentPipe, FormsModule, RouterLink, Doodle],
  template: `
    <div class="page">
      @if (p(); as p) {
        <section class="card who tape">
          <div class="avatar" aria-hidden="true">{{ initial() }}</div>
          <div class="info">
            <h1>{{ p.user.displayName || p.user.username }}</h1>
            <p class="muted small">
              {{ '@' + p.user.username }} · {{ p.user.role === 'admin' ? 'администратор' : 'ученик' }}
              · с нами с {{ p.user.createdAt | date: 'd MMMM y' }}
              @if (p.firstAttemptAt) { · первая практика {{ p.firstAttemptAt | date: 'd MMM y' }} }
            </p>
          </div>
          <div class="streak" title="Дней подряд с практикой">
            <span class="fire">🔥</span>
            <b>{{ p.dayStreak }}</b>
            <small>{{ daysWord(p.dayStreak) }} подряд<br /><span class="faint">рекорд {{ p.bestDayStreak }}</span></small>
          </div>
        </section>

        <div class="tiles big">
          <div class="tile"><div class="v">{{ p.totals.attempts }}</div><div class="k">ответов</div></div>
          <div class="tile"><div class="v">{{ p.totals.accuracy === null ? '—' : (p.totals.accuracy | percent: '1.0-0') }}</div><div class="k">верно</div></div>
          <div class="tile"><div class="v">{{ p.totals.avgScore === null ? '—' : (p.totals.avgScore | number: '1.1-1') }}</div><div class="k">средняя оценка</div></div>
          <div class="tile"><div class="v">{{ p.activeDays }}</div><div class="k">активных дней</div></div>
          <div class="tile"><div class="v">{{ minutes() }}</div><div class="k">минут практики</div></div>
          <div class="tile"><div class="v">{{ p.totals.bestStreak }}</div><div class="k">лучшая серия</div></div>
          <div class="tile"><div class="v">{{ p.totals.today }}<small class="faint">/{{ p.user.dailyGoal }}</small></div><div class="k">сегодня</div></div>
          <div class="tile"><div class="v">{{ p.totals.llmChecked }}</div><div class="k">проверок нейросетью</div></div>
        </div>

        <section class="card alt">
          <h2><app-doodle name="star" [size]="26" /> Активность</h2>
          <app-heatmap [days]="p.heatmap" />
        </section>

        <div class="two">
          <section class="card">
            <h2>Навыки</h2>
            <app-radar-chart [axes]="axes()" ariaLabel="Навыки по всем темам" [seed]="21" />
            <p class="faint small center">по последним 100 ответам во всех темах</p>
          </section>
          <section class="card alt">
            <h2>Когда занимаешься</h2>
            <div class="bars">
              @for (h of p.hours; track $index) {
                <div class="bar" [title]="$index + ':00 — ' + h"><i [style.height.%]="pct(h, maxHour())"></i></div>
              }
            </div>
            <div class="axis small faint"><span>0</span><span>6</span><span>12</span><span>18</span><span>23</span></div>
            <hr class="squiggle" />
            <div class="wd">
              @for (w of p.weekdays; track $index) {
                <div class="wdi"><span class="small">{{ wd[$index] }}</span><div class="hbar"><i [style.width.%]="pct(w, maxWd())"></i></div><span class="small faint">{{ w }}</span></div>
              }
            </div>
          </section>
        </div>

        <section class="card">
          <h2>Темы</h2>
          @for (t of p.topics; track t.slug) {
            <a class="trow" [routerLink]="['/t', t.slug]">
              <span class="emoji">{{ t.emoji }}</span>
              <b>{{ t.title }}</b>
              <span class="spacer"></span>
              <span class="small muted">{{ t.attempts }} ответов · {{ t.attempts ? ((t.correct / t.attempts) | percent: '1.0-0') : '—' }} верно
                @if (t.avgScore !== null) { · ★ {{ t.avgScore }} }</span>
            </a>
          }
        </section>

        <!-- Игры — отдельная практика на тех же словах: показываем рекорд и сколько слов сбито. -->
        @if (p.games.length) {
          <section class="card alt">
            <h2>Игры</h2>
            @for (g of p.games; track g.key) {
              <a class="trow" [routerLink]="['/games', g.key]">
                <span class="emoji">{{ g.emoji }}</span>
                <b>{{ g.title }}</b>
                <span class="spacer"></span>
                <span class="small muted">
                  @if (g.plays) { 🏆 {{ g.best | number }} · сбито слов: {{ g.hits }} · партий: {{ g.plays }} }
                  @else { ещё не играл — попробуй! }
                </span>
              </a>
            }
          </section>
        }

        <div class="two">
          <section class="card alt">
            <h2>Настройки</h2>
            <form class="stack" (ngSubmit)="saveProfile()">
              <div class="field"><label for="dn">Имя</label><input id="dn" class="input" name="dn" [(ngModel)]="displayName" /></div>
              <div class="field"><label for="dg">Цель на день (ответов)</label><input id="dg" class="input" type="number" min="1" max="500" name="dg" [(ngModel)]="dailyGoal" /></div>
              <div class="row"><button class="btn primary" type="submit">Сохранить</button>@if (saved()) { <span class="good small">сохранено ✓</span> }</div>
            </form>
          </section>
          <section class="card" id="password">
            <h2>Пароль</h2>
            @if (p.user.mustChangePassword) { <div class="alert small">Ты входишь с выданным паролем — поменяй его на свой.</div> }
            <form class="stack" (ngSubmit)="changePassword()">
              <div class="field"><label for="cp">Текущий пароль</label><input id="cp" class="input" type="password" name="cp" [(ngModel)]="pwCurrent" autocomplete="current-password" /></div>
              <div class="field"><label for="np">Новый пароль (от 8 символов)</label><input id="np" class="input" type="password" name="np" [(ngModel)]="pwNext" autocomplete="new-password" /></div>
              @if (pwMsg()) { <div class="alert small" [class.bad]="!pwOk()" [class.good]="pwOk()">{{ pwMsg() }}</div> }
              <button class="btn" type="submit">Сменить пароль</button>
            </form>
          </section>
        </div>
      } @else {
        <div class="center"><span class="spinner"></span></div>
      }
    </div>
  `,
  styles: `
    .page > * + * { margin-top: 26px; }
    .who { display: flex; align-items: center; gap: 22px; flex-wrap: wrap; }
    .who h1 { margin: 0; }
    .who p { margin: 4px 0 0; }
    .info { flex: 1; min-width: 220px; }
    .avatar { width: 84px; height: 84px; display: grid; place-items: center; font: 700 3rem var(--font-hand);
              background: var(--marker); color: #2a2733; border: 2.5px solid var(--line); border-radius: 48% 52% 45% 55% / 55% 45% 55% 45%;
              transform: rotate(-6deg); box-shadow: var(--shadow-sm); }
    .streak { display: flex; align-items: center; gap: 8px; }
    .streak .fire { font-size: 2.2rem; animation: wiggle 2.4s ease-in-out infinite; }
    .streak b { font: 700 3rem var(--font-hand); line-height: 1; }
    .streak small { line-height: 1.2; font-weight: 700; }
    .tiles.big { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
    .tile .v small { font-size: 1.2rem; }
    h2 { display: flex; align-items: center; gap: 8px; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 26px; }
    .bars { display: flex; align-items: flex-end; gap: 3px; height: 120px; margin-top: 8px; }
    .bar { flex: 1; height: 100%; display: flex; align-items: flex-end; }
    .bar i { display: block; width: 100%; min-height: 2px; background: var(--blue); border-radius: 4px 4px 1px 1px; border: 1.5px solid var(--line); border-bottom: 0; }
    .axis { display: flex; justify-content: space-between; margin-top: 4px; }
    .wd { display: flex; flex-direction: column; gap: 5px; }
    .wdi { display: grid; grid-template-columns: 26px 1fr 40px; gap: 8px; align-items: center; }
    .hbar { height: 12px; border: 1.5px solid var(--line); border-radius: 3px 8px 4px 9px; overflow: hidden; background: var(--paper-2); }
    .hbar i { display: block; height: 100%; background: var(--coral); }
    .trow { display: flex; align-items: center; gap: 12px; padding: 10px 4px; text-decoration: none; border-bottom: 1.5px dashed color-mix(in srgb, var(--line) 30%, transparent); }
    .trow:last-child { border-bottom: 0; }
    .trow .emoji { font-size: 1.6rem; }
    .good { color: var(--good); }
    @media (max-width: 860px) { .two { grid-template-columns: 1fr; } }
  `,
})
export class ProfilePage {
  private api = inject(Api);
  private auth = inject(Auth);
  readonly p = signal<Profile | null>(null);
  readonly saved = signal(false);
  readonly pwMsg = signal('');
  readonly pwOk = signal(false);
  readonly wd = WEEKDAYS;
  displayName = '';
  dailyGoal = 20;
  pwCurrent = '';
  pwNext = '';

  readonly initial = computed(() => {
    const u = this.p()?.user;
    return (u?.displayName || u?.username || '?').trim().charAt(0).toUpperCase();
  });
  // Минуты практики считают и темы, и игры: время в игре — тоже занятие английским.
  readonly minutes = computed(() => Math.round(((this.p()?.totals.totalDurationMs ?? 0) + (this.p()?.gameDurationMs ?? 0)) / 60000));
  readonly maxHour = computed(() => Math.max(1, ...(this.p()?.hours ?? [])));
  readonly maxWd = computed(() => Math.max(1, ...(this.p()?.weekdays ?? [])));
  readonly axes = computed<RadarAxis[]>(() =>
    (this.p()?.skills ?? []).map(s => ({ label: s.label, value: s.value, hint: s.description })));

  constructor() {
    this.load();
  }

  async load() {
    const p = await this.api.profile();
    this.p.set(p);
    this.displayName = p.user.displayName;
    this.dailyGoal = p.user.dailyGoal;
  }

  pct(v: number, max: number) {
    return (v / max) * 100;
  }

  daysWord(n: number) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'день';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'дня';
    return 'дней';
  }

  async saveProfile() {
    await this.api.updateMe({ displayName: this.displayName, dailyGoal: Number(this.dailyGoal) });
    await this.auth.refresh();
    await this.load();
    this.saved.set(true);
    setTimeout(() => this.saved.set(false), 2000);
  }

  async changePassword() {
    try {
      await this.api.changePassword(this.pwCurrent, this.pwNext);
      this.pwOk.set(true);
      this.pwMsg.set('Пароль изменён');
      this.pwCurrent = this.pwNext = '';
      await this.auth.refresh();
      await this.load();
    } catch (e) {
      this.pwOk.set(false);
      this.pwMsg.set((e as Error).message);
    }
  }
}
