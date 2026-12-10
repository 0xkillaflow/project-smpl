import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Auth } from '../core/auth';
import { ThemeService } from '../core/theme';
import { Doodle } from '../shared/doodle';

@Component({
  selector: 'app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Doodle],
  template: `
    <header class="bar">
      <div class="inner">
        <a routerLink="/" class="logo">Ink<span class="marker">ling</span></a>
        <nav>
          <a routerLink="/" routerLinkActive="on" [routerLinkActiveOptions]="{ exact: true }">Темы</a>
          <a routerLink="/games" routerLinkActive="on">Игры</a>
          <a routerLink="/profile" routerLinkActive="on">Профиль</a>
          @if (auth.isAdmin()) { <a routerLink="/admin" routerLinkActive="on">Админка</a> }
        </nav>
        <span class="spacer"></span>
        <button class="btn ghost icon" (click)="theme.toggle()" [title]="theme.theme() === 'dark' ? 'Светлая тема' : 'Тёмная тема'"
                [attr.aria-label]="theme.theme() === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'">
          <app-doodle [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" [size]="22" />
        </button>
        <a routerLink="/profile" class="me" [title]="auth.user()?.username">{{ initial() }}</a>
        <button class="btn ghost small out" (click)="auth.logout()">Выйти</button>
      </div>
    </header>
    @if (auth.user()?.mustChangePassword) {
      <div class="pw-banner">🔑 Ты вошёл с временным паролем. <a routerLink="/profile" fragment="password">Сменить пароль</a></div>
    }
    <main><router-outlet /></main>
  `,
  styles: `
    .bar { position: sticky; top: 0; z-index: 10; background: color-mix(in srgb, var(--paper) 88%, transparent); backdrop-filter: blur(6px);
           border-bottom: 2px solid var(--line); }
    .bar::after { content: ''; position: absolute; left: 0; right: 0; bottom: -6px; height: 4px;
                  border-bottom: 1.5px solid color-mix(in srgb, var(--line) 35%, transparent); border-radius: 0 0 50% 40% / 0 0 6px 4px; }
    .inner { max-width: 1240px; margin: 0 auto; padding: 10px 20px; display: flex; align-items: center; gap: 22px; }
    .logo { font: 700 2.1rem var(--font-hand); text-decoration: none; line-height: 1; }
    nav { display: flex; gap: 6px; }
    nav a { font: 700 1.35rem var(--font-hand); text-decoration: none; color: var(--ink-soft); padding: 2px 10px; border-radius: 10px 4px 12px 6px; }
    nav a:hover { color: var(--ink); }
    nav a.on { color: var(--ink); background: color-mix(in srgb, var(--marker) 55%, transparent); }
    .me { width: 38px; height: 38px; display: grid; place-items: center; text-decoration: none; font: 700 1.4rem var(--font-hand);
          background: var(--marker); color: #2a2733; border: 2px solid var(--line); border-radius: 48% 52% 45% 55% / 55% 45% 55% 45%; }
    .pw-banner { text-align: center; padding: 8px 16px; background: var(--warn-bg); border-bottom: 1.5px dashed var(--line); font-weight: 600; font-size: .92rem; }
    .pw-banner a { font-weight: 800; }
    @media (max-width: 640px) {
      .inner { gap: 10px; padding: 8px 12px; }
      .logo { font-size: 1.7rem; }
      nav a { font-size: 1.15rem; padding: 2px 6px; }
      .out { display: none; }
    }
    @media (max-width: 420px) { .me { display: none; } }
  `,
})
export class Shell {
  readonly auth = inject(Auth);
  readonly theme = inject(ThemeService);
  initial() {
    const u = this.auth.user();
    return (u?.displayName || u?.username || '?').charAt(0).toUpperCase();
  }
}
