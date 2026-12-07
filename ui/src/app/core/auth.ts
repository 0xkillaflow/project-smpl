import { HttpInterceptorFn } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { tap } from 'rxjs';
import { Api } from './api.service';
import { User } from './models';

const TOKEN_KEY = 'inkling.token';

function readToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

@Injectable({ providedIn: 'root' })
export class Auth {
  private api = inject(Api);
  private router = inject(Router);

  readonly token = signal<string | null>(readToken());
  readonly user = signal<User | null>(null);
  readonly isAdmin = computed(() => this.user()?.role === 'admin');
  private loaded: Promise<User | null> | null = null;

  /** Resolves the current user once per app start (used by guards). */
  ensureLoaded(): Promise<User | null> {
    if (!this.token()) return Promise.resolve(null);
    if (!this.loaded) {
      this.loaded = this.api.me().then(u => { this.user.set(u); return u; }).catch(() => { this.clear(); return null; });
    }
    return this.loaded;
  }

  async login(username: string, password: string) {
    const r = await this.api.login(username, password);
    try { localStorage.setItem(TOKEN_KEY, r.token); } catch { /* private mode */ }
    this.token.set(r.token);
    this.user.set(r.user);
    this.loaded = Promise.resolve(r.user);
    return r.user;
  }

  async refresh() {
    this.user.set(await this.api.me());
  }

  logout() {
    this.clear();
    this.router.navigateByUrl('/login');
  }

  clear() {
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
    this.token.set(null);
    this.user.set(null);
    this.loaded = null;
  }
}

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(Auth);
  const t = auth.token();
  const r = t ? req.clone({ setHeaders: { Authorization: `Bearer ${t}` } }) : req;
  return next(r).pipe(tap({
    error: (e) => {
      if (e?.status === 401 && !req.url.endsWith('/auth/login') && auth.token()) auth.logout();
    },
  }));
};

export const authGuard: CanActivateFn = async () => {
  const auth = inject(Auth);
  const router = inject(Router);
  return (await auth.ensureLoaded()) ? true : router.parseUrl('/login');
};

export const adminGuard: CanActivateFn = async () => {
  const auth = inject(Auth);
  const router = inject(Router);
  const u = await auth.ensureLoaded();
  return u?.role === 'admin' ? true : router.parseUrl('/');
};

export const guestGuard: CanActivateFn = async () => {
  const auth = inject(Auth);
  const router = inject(Router);
  return (await auth.ensureLoaded()) ? router.parseUrl('/') : true;
};
