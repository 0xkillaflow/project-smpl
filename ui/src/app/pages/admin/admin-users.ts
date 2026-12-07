import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api.service';
import { Auth } from '../../core/auth';
import { AdminUser } from '../../core/models';

@Component({
  selector: 'app-admin-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, DatePipe],
  template: `
    <form class="card alt create" (ngSubmit)="create()">
      <h2>Новый пользователь</h2>
      <div class="grid">
        <div class="field"><label for="un">Логин</label><input id="un" class="input" name="un" [(ngModel)]="username" placeholder="anna" required /></div>
        <div class="field"><label for="dn">Имя</label><input id="dn" class="input" name="dn" [(ngModel)]="displayName" placeholder="Анна" /></div>
        <div class="field"><label for="pw">Пароль</label><input id="pw" class="input" name="pw" [(ngModel)]="password" placeholder="пусто — сгенерировать" /></div>
        <div class="field"><label for="rl">Роль</label>
          <select id="rl" class="input" name="rl" [(ngModel)]="role"><option value="user">ученик</option><option value="admin">администратор</option></select>
        </div>
      </div>
      <div class="row"><button class="btn primary" type="submit">Создать</button></div>
    </form>

    @if (notice()) {
      <div class="alert good notice rise">
        <b>{{ notice() }}</b>
        <div class="small muted">Передайте данные пользователю — пароль показывается один раз. При первом входе система попросит сменить его.</div>
        <button class="btn small ghost" (click)="notice.set('')">понятно</button>
      </div>
    }
    @if (error()) { <div class="alert bad notice">{{ error() }}</div> }

    <section class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Пользователь</th><th>Роль</th><th>Ответов</th><th>Ср. оценка</th><th>Последний вход</th><th></th></tr></thead>
          <tbody>
            @for (u of users(); track u.id) {
              <tr [class.off]="!u.isActive">
                <td><b>{{ u.displayName || u.username }}</b><div class="small faint">{{ '@' + u.username }} · входов {{ u.loginCount }}</div></td>
                <td>
                  <select class="input slim" [ngModel]="u.role" (ngModelChange)="setRole(u, $event)" [disabled]="u.id === me()">
                    <option value="user">ученик</option><option value="admin">админ</option>
                  </select>
                </td>
                <td>{{ u.attempts }} <span class="faint small">({{ u.correct }} ✓)</span></td>
                <td>{{ u.avgScore ?? '—' }}</td>
                <td class="small">{{ u.lastLoginAt ? (u.lastLoginAt | date: 'd MMM, HH:mm') : 'никогда' }}</td>
                <td class="actions">
                  <button class="btn small" (click)="reset(u)">сбросить пароль</button>
                  @if (u.id !== me()) {
                    <button class="btn small" (click)="toggle(u)">{{ u.isActive ? 'отключить' : 'включить' }}</button>
                    <button class="btn small danger" (click)="remove(u)">удалить</button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </section>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 22px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; margin-bottom: 14px; }
    .notice { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
    .slim { padding: 4px 8px; width: auto; }
    .actions { display: flex; gap: 6px; flex-wrap: wrap; }
    tr.off td { opacity: .5; }
  `,
})
export class AdminUsers {
  private api = inject(Api);
  private auth = inject(Auth);
  readonly users = signal<AdminUser[]>([]);
  readonly notice = signal('');
  readonly error = signal('');
  username = '';
  displayName = '';
  password = '';
  role = 'user';

  me() { return this.auth.user()?.id; }

  constructor() { this.load(); }

  load() { this.api.users().then(u => this.users.set(u)); }

  private async run(fn: () => Promise<unknown>) {
    this.error.set('');
    try { await fn(); this.load(); } catch (e) { this.error.set((e as Error).message); }
  }

  create() {
    return this.run(async () => {
      const r = await this.api.createUser({ username: this.username, displayName: this.displayName, password: this.password || undefined, role: this.role });
      this.notice.set(`Логин: ${r.user.username} · пароль: ${r.password}`);
      this.username = this.displayName = this.password = '';
    });
  }

  reset(u: AdminUser) {
    if (!confirm(`Сбросить пароль для ${u.username}?`)) return;
    return this.run(async () => {
      const r = await this.api.updateUser(u.id, { resetPassword: true });
      this.notice.set(`Новый пароль для ${u.username}: ${r.password}`);
    });
  }

  toggle(u: AdminUser) { return this.run(() => this.api.updateUser(u.id, { isActive: !u.isActive })); }
  setRole(u: AdminUser, role: string) { return this.run(() => this.api.updateUser(u.id, { role })); }

  remove(u: AdminUser) {
    if (!confirm(`Удалить ${u.username} вместе со всей статистикой? Это нельзя отменить.`)) return;
    return this.run(() => this.api.deleteUser(u.id));
  }
}
