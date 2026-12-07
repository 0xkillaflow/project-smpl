import { Routes } from '@angular/router';
import { adminGuard, authGuard, guestGuard } from './core/auth';
import { Shell } from './layout/shell';

export const routes: Routes = [
  { path: 'login', canActivate: [guestGuard], loadComponent: () => import('./pages/login/login-page').then(m => m.LoginPage), title: 'Вход · Inkling' },
  {
    path: '',
    component: Shell,
    canActivate: [authGuard],
    children: [
      { path: '', loadComponent: () => import('./pages/topics/topics-page').then(m => m.TopicsPage), title: 'Темы · Inkling' },
      { path: 't/:slug', loadComponent: () => import('./pages/topic/topic-page').then(m => m.TopicPage), title: 'Практика · Inkling' },
      { path: 'profile', loadComponent: () => import('./pages/profile/profile-page').then(m => m.ProfilePage), title: 'Профиль · Inkling' },
      { path: 'admin', canActivate: [adminGuard], loadComponent: () => import('./pages/admin/admin-page').then(m => m.AdminPage), title: 'Админка · Inkling' },
    ],
  },
  { path: '**', redirectTo: '' },
];
