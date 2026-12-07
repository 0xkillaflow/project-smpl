import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Auth } from '../../core/auth';
import { ThemeService } from '../../core/theme';
import { Doodle } from '../../shared/doodle';

@Component({
  selector: 'app-login-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, Doodle],
  template: `
    <div class="wrap">
      <button class="btn ghost icon theme" (click)="theme.toggle()" [attr.aria-label]="'Тема: ' + theme.theme()">
        <app-doodle [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" [size]="22" />
      </button>
      <div class="art" aria-hidden="true">
        <span class="q q1">Do you…?</span>
        <span class="q q2">Who called?</span>
        <span class="q q3">…isn't it?</span>
        <span class="q q4">Could you tell me…</span>
      </div>
      <form class="card tape box" (ngSubmit)="submit()">
        <h1 class="logo">Ink<span class="marker">ling</span></h1>
        <p class="muted">Английский, который пишется от руки ✍️</p>
        <div class="field">
          <label for="u">Логин</label>
          <input id="u" class="input" name="username" [(ngModel)]="username" autocomplete="username" required autofocus />
        </div>
        <div class="field">
          <label for="p">Пароль</label>
          <input id="p" class="input" type="password" name="password" [(ngModel)]="password" autocomplete="current-password" required />
        </div>
        @if (error()) { <div class="alert bad small">{{ error() }}</div> }
        <button class="btn primary full" type="submit" [disabled]="busy()">
          @if (busy()) { <span class="spinner"></span> } Войти
        </button>
        <p class="faint small center">Аккаунты выдаёт администратор.</p>
      </form>
    </div>
  `,
  styles: `
    .wrap { min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; position: relative; overflow: hidden; }
    .theme { position: absolute; top: 16px; right: 16px; }
    .box { width: min(400px, 100%); display: flex; flex-direction: column; gap: 14px; padding: 34px 30px 24px; z-index: 1; }
    .logo { font-size: 3.6rem; margin: 0; text-align: center; }
    .box > p { text-align: center; margin: -10px 0 4px; }
    .full { justify-content: center; width: 100%; padding: 11px; font-size: 1.05rem; }
    .art { position: absolute; inset: 0; pointer-events: none; }
    .q { position: absolute; font-family: var(--font-hand); font-size: 2rem; color: var(--ink-faint); opacity: .55; }
    .q1 { top: 12%; left: 9%; transform: rotate(-10deg); }
    .q2 { top: 20%; right: 10%; transform: rotate(7deg); }
    .q3 { bottom: 16%; left: 12%; transform: rotate(5deg); }
    .q4 { bottom: 11%; right: 8%; transform: rotate(-6deg); }
    @media (max-width: 640px) { .q { font-size: 1.4rem; } .q2, .q4 { display: none; } }
  `,
})
export class LoginPage {
  private auth = inject(Auth);
  private router = inject(Router);
  readonly theme = inject(ThemeService);
  readonly error = signal('');
  readonly busy = signal(false);
  username = '';
  password = '';

  async submit() {
    if (!this.username || !this.password) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.auth.login(this.username, this.password);
      await this.router.navigateByUrl('/');
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
