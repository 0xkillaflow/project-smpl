export interface User {
  id: number;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
  isActive: boolean;
  mustChangePassword: boolean;
  dailyGoal: number;
  createdAt: string;
  lastLoginAt: string | null;
  loginCount: number;
}

export interface TopicListItem {
  id: number;
  slug: string;
  title: string;
  subtitle: string;
  emoji: string;
  trainerKind: string;
  isEnabled: boolean;
  exercises: number;
  attempts: number;
  correct: number;
  avgScore: number | null;
  lastAt: string | null;
}

export interface Category {
  key: string;
  label: string;
  english: string;
  emoji: string;
  persona: string;
  hint: string;
}

export interface Skill {
  key: string;
  label: string;
  description: string;
}

export interface ScaleRow {
  score: number;
  title: string;
  text: string;
}

export interface TrainerInfo {
  kind: string;
  choiceLabel: string;
  choiceSkill: Skill;
  categories: Category[];
  skills: Skill[];
  scoreScale: ScaleRow[];
}

export interface TopicDetail {
  topic: TopicListItem;
  theory: string;
  trainer: TrainerInfo;
}

export interface NextExercise {
  id: number;
  prompt: string;
  seen: number;
  lastScore: number | null;
}

export interface ErrorItem {
  tag: string;
  message: string;
}

export interface Evaluation {
  score: number;
  isCorrect: boolean;
  answerOk: boolean;
  choiceCorrect: boolean;
  source: 'reference' | 'cache' | 'llm' | 'heuristic' | 'skip';
  /** one-line "what is wrong and why" from the LLM; empty for reference/offline checks */
  summary: string;
  feedback: string;
  corrected: string;
  choiceComment: string;
  category: string;
  accepted: string[];
  references: string[];
  skills?: Record<string, number>;
  errors: ErrorItem[];
  llmLatencyMs: number;
  notice?: string;
}

export interface SubmitResult {
  attemptId: number;
  skipped: boolean;
  note: string;
  evaluation: Evaluation;
}

export interface SkillValue extends Skill {
  value: number | null;
  samples: number;
}

export interface Totals {
  attempts: number;
  skipped: number;
  correct: number;
  answerOk: number;
  choiceCorrect: number;
  accuracy: number | null;
  avgScore: number | null;
  avgScoreRecent: number | null;
  today: number;
  todayCorrect: number;
  avgDurationMs: number | null;
  totalDurationMs: number;
  llmChecked: number;
  referenceHits: number;
  uniqueExercises: number;
  totalExercises: number;
  /** full rounds over all sentences (min times any sentence was shown) */
  laps: number;
  currentStreak: number;
  bestStreak: number;
  dailyGoal: number;
}

export interface CategoryStat extends Category {
  attempts: number;
  correct: number;
  choiceCorrect: number;
  avgScore: number | null;
}

export interface TopicStats {
  totals: Totals;
  skills: SkillValue[];
  categories: CategoryStat[];
  recent: { score: number | null; correct: boolean; skipped: boolean; at: string }[];
  distribution: number[];
  errorTags: { tag: string; count: number }[];
  confusions: { expected: string; selected: string; count: number }[];
}

export interface HistoryItem {
  id: number;
  prompt: string;
  answer: string;
  selected: string;
  category: string;
  skipped: boolean;
  isCorrect: boolean;
  choiceCorrect: boolean;
  score: number | null;
  source: string;
  summary: string;
  feedback: string;
  corrected: string;
  durationMs: number;
  createdAt: string;
}

export interface HeatDay {
  date: string;
  count: number;
  correct: number;
  /** Сколько из count — слова в играх (count = ответы в темах + слова в играх). */
  games: number;
  avgScore: number | null;
  minutes: number;
}

export interface Profile {
  user: User;
  totals: Totals;
  skills: SkillValue[];
  heatmap: HeatDay[];
  dayStreak: number;
  bestDayStreak: number;
  activeDays: number;
  firstAttemptAt: string | null;
  hours: number[];
  weekdays: number[];
  topics: { slug: string; title: string; emoji: string; attempts: number; correct: number; avgScore: number | null; lastAt: string | null }[];
  /** Сводка по играм и их суммарная длительность (минуты практики = темы + игры). */
  games: GameSummary[];
  gameDurationMs: number;
}

export interface LlmSettings {
  enabled: boolean;
  apiKey: string;
  apiKeySet: boolean;
  apiKeyHint: string;
  baseUrl: string;
  model: string;
  temperature: string;
  timeoutSec: number;
  extraJson: string;
  strictness: 'lenient' | 'normal' | 'strict';
}

export interface AdminUser extends User {
  attempts: number;
  correct: number;
  avgScore: number | null;
  lastActive: string | null;
}

export interface AdminOverview {
  users: number;
  activeUsers7d: number;
  attempts: number;
  attemptsToday: number;
  llmCalls: number;
  llmErrors: number;
  llmCalls24h: number;
  promptTokens: number;
  completionTokens: number;
  avgLatencyMs: number;
  cacheEntries: number;
  cacheHits: number;
  referenceHits: number;
  lastError: string;
  llmReady: boolean;
  model: string;
  gameSessions: number;
  gameSessionsToday: number;
  gameHits: number;
}

export interface AdminTopic extends TopicListItem {
  theory: string;
}

export interface AdminExercise {
  id: number;
  prompt: string;
  answers: string[];
  meta: { types?: string[]; note?: string };
  isEnabled: boolean;
  attempts: number;
  accuracy: number | null;
  createdAt: string;
}

// ---- игры -------------------------------------------------------------------

export interface GameInfo {
  key: string;
  title: string;
  subtitle: string;
  emoji: string;
  hint: string;
}

export interface GameSummary extends GameInfo {
  plays: number;
  best: number;
  hits: number;
  lastAt: string | null;
}

/** Размер модели Whisper для распознавания речи в браузере. */
export type AsrModel = 'tiny.en' | 'base.en' | 'small.en';

export interface GameSettings {
  lives: number;
  asrModel: AsrModel;
  speed: number;
  tolerance: 'strict' | 'normal' | 'lenient';
}

/** Движок озвучки: нейросеть Kokoro-82M на сервере или встроенный синтез речи ОС. */
export type TtsEngine = 'kokoro' | 'browser';

/** Настройки озвучки слов (админка → Игры → Озвучка). */
export interface TtsSettings {
  engine: TtsEngine;
  /** Пул голосов Kokoro: каждому слову — случайный из пула. */
  voices: string[];
  /** Второй голос для смешивания стилей; пусто — без смешивания. */
  mixVoice: string;
  /** Доля второго голоса в смеси, 0.05–0.95. */
  mixRatio: number;
  speed: number;
  /** Скорость повтора по пробелу. */
  repeatSpeed: number;
  volume: number;
}

/** Состояние серверной озвучки (админка → Игры → Озвучка). */
export interface TtsStatus {
  /** Адрес контейнера Kokoro-FastAPI. */
  url: string;
  available: boolean;
  error: string;
  /** Версия движка: каталог кэша и часть адреса клипа; пусто — сервер ещё ни разу не ответил. */
  engine: string;
  cache: { dir: string; versions: { engine: string; clips: number; bytes: number }[] };
  prewarm: { running: boolean; total: number; done: number; synthesized: number; failed: number; error: string };
}

export interface GameDetail {
  game: GameInfo;
  settings: GameSettings;
  tts: TtsSettings;
  /** Версия движка озвучки на сервере — входит в адрес клипа (см. TtsService.configure). */
  ttsEngine: string;
  words: { total: number; withPictures: number };
}

export interface GameWord {
  id: number;
  en: string;
  ru: string;
  level: string;
  pos: string;
  /** Внутренность SVG (viewBox 0 0 100 100); пусто — без картинки. */
  picture: string;
  /** Все английские варианты, которые засчитываются. */
  accept: string[];
  /** Только варианты написания из админки (без синонимов по переводу). */
  alts: string[];
}

export interface GameEvent {
  wordId: number;
  hit: boolean;
  reactionMs: number;
  heard: string;
  at: number;
}

export interface GameSessionResult {
  startedAt: number;
  durationMs: number;
  score: number;
  hits: number;
  misses: number;
  wrongCalls: number;
  bestCombo: number;
  level: number;
  lives: number;
  options: Record<string, unknown>;
  events: GameEvent[];
}

export interface GameStats {
  totals: {
    plays: number; best: number; bestCombo: number; maxLevel: number; hits: number; misses: number; wrongCalls: number;
    minutes: number; avgReactionMs: number | null; wordsSeen: number; wordsMastered: number; today: number;
  };
  recent: { score: number; hits: number; level: number; at: string }[];
  hardest: { id: number; en: string; ru: string; picture: string; hits: number; misses: number }[];
  levels: { level: string; hits: number; misses: number }[];
}

export interface AdminWord {
  id: number;
  en: string;
  pos: string;
  level: string;
  ru: string;
  alts: string[];
  picture: string;
  isEnabled: boolean;
  hits: number;
  misses: number;
}
