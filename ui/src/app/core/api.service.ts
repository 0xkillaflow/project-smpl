import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  AdminExercise, AdminOverview, AdminTopic, AdminUser, AdminWord, GameDetail, GameSessionResult, GameSettings, GameStats,
  GameSummary, GameWord, HistoryItem, LlmSettings, NextExercise, Profile, SubmitResult, TopicDetail, TopicListItem, TopicStats, TtsSettings, TtsStatus, User,
} from './models';

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** Thin promise-based API client. Errors are normalised to Error(message). */
@Injectable({ providedIn: 'root' })
export class Api {
  private http = inject(HttpClient);

  private async call<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      if (e instanceof HttpErrorResponse) {
        const msg = (e.error && typeof e.error === 'object' && e.error.error) || (e.status === 0 ? 'Сервер недоступен' : e.message);
        throw new Error(msg);
      }
      throw e;
    }
  }
  private get<T>(url: string) { return this.call(firstValueFrom(this.http.get<T>('/api' + url))); }
  private post<T>(url: string, body: unknown = {}) { return this.call(firstValueFrom(this.http.post<T>('/api' + url, body))); }
  private put<T>(url: string, body: unknown) { return this.call(firstValueFrom(this.http.put<T>('/api' + url, body))); }
  private patch<T>(url: string, body: unknown) { return this.call(firstValueFrom(this.http.patch<T>('/api' + url, body))); }
  private del<T>(url: string) { return this.call(firstValueFrom(this.http.delete<T>('/api' + url))); }

  // auth / me
  login(username: string, password: string) { return this.post<{ token: string; user: User }>('/auth/login', { username, password }); }
  me() { return this.get<User>('/me'); }
  updateMe(body: { displayName?: string; dailyGoal?: number }) { return this.patch<User>('/me', body); }
  changePassword(current: string, next: string) { return this.post<{ ok: boolean }>('/me/password', { current, next }); }
  profile() { return this.get<Profile>(`/me/profile?tz=${encodeURIComponent(tz())}`); }

  // topics & practice
  topics() { return this.get<TopicListItem[]>('/topics'); }
  topic(slug: string) { return this.get<TopicDetail>(`/topics/${slug}`); }
  next(slug: string, exclude?: number) { return this.get<NextExercise>(`/topics/${slug}/next${exclude ? '?exclude=' + exclude : ''}`); }
  submit(slug: string, body: { exerciseId: number; answer?: string; selected?: string; durationMs: number; skipped?: boolean }) {
    return this.post<SubmitResult>(`/topics/${slug}/attempts`, body);
  }
  history(slug: string, limit = 30) { return this.get<HistoryItem[]>(`/topics/${slug}/attempts?limit=${limit}`); }
  stats(slug: string) { return this.get<TopicStats>(`/topics/${slug}/stats?tz=${encodeURIComponent(tz())}`); }

  // games
  games() { return this.get<GameSummary[]>('/games'); }
  game(key: string) { return this.get<GameDetail>(`/games/${key}`); }
  gameWords(key: string, q: { set: 'pictures' | 'all'; levels: string[]; exclude: number[]; limit?: number }) {
    const p = new URLSearchParams({ set: q.set, levels: q.levels.join(','), exclude: q.exclude.join(','), limit: String(q.limit ?? 40) });
    return this.get<GameWord[]>(`/games/${key}/words?${p}`);
  }
  saveGameSession(key: string, body: GameSessionResult) {
    return this.post<{ saved: boolean; id?: number; prevBest?: number; isRecord?: boolean }>(`/games/${key}/sessions`, body);
  }
  gameStats(key: string) { return this.get<GameStats>(`/games/${key}/stats?tz=${encodeURIComponent(tz())}`); }

  // admin
  overview() { return this.get<AdminOverview>('/admin/overview'); }
  settings() { return this.get<LlmSettings>('/admin/settings'); }
  saveSettings(s: Partial<LlmSettings> & { clearApiKey?: boolean }) { return this.put<LlmSettings>('/admin/settings', s); }
  testSettings(s?: Partial<LlmSettings>) {
    return this.post<{ ok: boolean; error?: string; reply?: string; model?: string; latencyMs: number; promptTokens?: number; completionTokens?: number }>('/admin/settings/test', s ?? {});
  }
  listModels(s: { apiKey?: string; baseUrl?: string }) {
    return this.post<{ id: string; owned_by: string; created: number }[]>('/admin/settings/models', s);
  }
  users() { return this.get<AdminUser[]>('/admin/users'); }
  createUser(body: { username: string; displayName: string; password?: string; role: string }) {
    return this.post<{ user: User; password: string; generated: boolean }>('/admin/users', body);
  }
  updateUser(id: number, body: { displayName?: string; role?: string; isActive?: boolean; resetPassword?: boolean; password?: string }) {
    return this.patch<{ user: User; password?: string }>(`/admin/users/${id}`, body);
  }
  deleteUser(id: number) { return this.del<{ ok: boolean }>(`/admin/users/${id}`); }
  adminTopics() { return this.get<AdminTopic[]>('/admin/topics'); }
  updateTopic(id: number, body: { title: string; subtitle: string; emoji: string; theory: string; isEnabled: boolean }) {
    return this.put<{ ok: boolean }>(`/admin/topics/${id}`, body);
  }
  exercises(topicId: number) { return this.get<AdminExercise[]>(`/admin/topics/${topicId}/exercises`); }
  createExercise(topicId: number, body: { prompt: string; answers: string[]; meta: object }) {
    return this.post<{ id: number }>(`/admin/topics/${topicId}/exercises`, body);
  }
  updateExercise(id: number, body: { prompt: string; answers: string[]; meta: object; isEnabled: boolean }) {
    return this.put<{ ok: boolean }>(`/admin/exercises/${id}`, body);
  }
  deleteExercise(id: number) { return this.del<{ ok: boolean; disabled: boolean }>(`/admin/exercises/${id}`); }
  gameSettings() { return this.get<GameSettings>('/admin/games/settings'); }
  saveGameSettings(s: GameSettings) { return this.put<GameSettings>('/admin/games/settings', s); }
  ttsSettings() { return this.get<TtsSettings>('/admin/tts'); }
  saveTtsSettings(s: TtsSettings) { return this.put<TtsSettings>('/admin/tts', s); }
  ttsStatus() { return this.get<TtsStatus>('/admin/tts/status'); }
  /** Удалить из кэша клипы версий движка, отличных от текущей. */
  removeStaleTts() { return this.del<TtsStatus>('/admin/tts/cache/stale'); }
  adminWords(q: { q?: string; level?: string; picture?: string; offset?: number; limit?: number }) {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
    return this.get<{ total: number; items: AdminWord[] }>(`/admin/words?${p}`);
  }
  createWord(w: Partial<AdminWord>) { return this.post<{ id: number }>('/admin/words', w); }
  updateWord(id: number, w: Partial<AdminWord>) { return this.put<{ ok: boolean }>(`/admin/words/${id}`, w); }
  deleteWord(id: number) { return this.del<{ deleted?: boolean; disabled?: boolean }>(`/admin/words/${id}`); }
}
