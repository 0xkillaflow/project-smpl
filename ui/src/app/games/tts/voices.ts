// Английские голоса Kokoro-82M v1.0. Оценки качества (grade) — из карточки
// модели на Hugging Face (hexgrad/Kokoro-82M, VOICES.md): чем выше, тем чище
// голос звучит на коротких фразах. Список дублируется на сервере (server/internal/tts)
// для проверки запросов — при добавлении голоса править оба места.

export interface KokoroVoice {
  id: string;
  name: string;
  /** a — американский акцент, b — британский (влияет и на фонемизацию). */
  accent: 'us' | 'gb';
  gender: 'f' | 'm';
  grade: string;
}

/** Подпись модели в админке: синтез идёт на сервере, в контейнере Kokoro-FastAPI. */
export const KOKORO_MODEL = 'Kokoro-82M v1.0 · сервер';

export const KOKORO_VOICES: KokoroVoice[] = [
  { id: 'af_heart', name: 'Heart', accent: 'us', gender: 'f', grade: 'A' },
  { id: 'af_bella', name: 'Bella', accent: 'us', gender: 'f', grade: 'A-' },
  { id: 'af_nicole', name: 'Nicole', accent: 'us', gender: 'f', grade: 'B-' },
  { id: 'af_aoede', name: 'Aoede', accent: 'us', gender: 'f', grade: 'C+' },
  { id: 'af_kore', name: 'Kore', accent: 'us', gender: 'f', grade: 'C+' },
  { id: 'af_sarah', name: 'Sarah', accent: 'us', gender: 'f', grade: 'C+' },
  { id: 'af_alloy', name: 'Alloy', accent: 'us', gender: 'f', grade: 'C' },
  { id: 'af_nova', name: 'Nova', accent: 'us', gender: 'f', grade: 'C' },
  { id: 'af_sky', name: 'Sky', accent: 'us', gender: 'f', grade: 'C-' },
  { id: 'af_jessica', name: 'Jessica', accent: 'us', gender: 'f', grade: 'D' },
  { id: 'af_river', name: 'River', accent: 'us', gender: 'f', grade: 'D' },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'us', gender: 'm', grade: 'C+' },
  { id: 'am_michael', name: 'Michael', accent: 'us', gender: 'm', grade: 'C+' },
  { id: 'am_puck', name: 'Puck', accent: 'us', gender: 'm', grade: 'C+' },
  { id: 'am_echo', name: 'Echo', accent: 'us', gender: 'm', grade: 'D' },
  { id: 'am_eric', name: 'Eric', accent: 'us', gender: 'm', grade: 'D' },
  { id: 'am_liam', name: 'Liam', accent: 'us', gender: 'm', grade: 'D' },
  { id: 'am_onyx', name: 'Onyx', accent: 'us', gender: 'm', grade: 'D' },
  { id: 'am_santa', name: 'Santa', accent: 'us', gender: 'm', grade: 'D-' },
  { id: 'am_adam', name: 'Adam', accent: 'us', gender: 'm', grade: 'F+' },
  { id: 'bf_emma', name: 'Emma', accent: 'gb', gender: 'f', grade: 'B-' },
  { id: 'bf_isabella', name: 'Isabella', accent: 'gb', gender: 'f', grade: 'C' },
  { id: 'bf_alice', name: 'Alice', accent: 'gb', gender: 'f', grade: 'D' },
  { id: 'bf_lily', name: 'Lily', accent: 'gb', gender: 'f', grade: 'D' },
  { id: 'bm_fable', name: 'Fable', accent: 'gb', gender: 'm', grade: 'C' },
  { id: 'bm_george', name: 'George', accent: 'gb', gender: 'm', grade: 'C' },
  { id: 'bm_lewis', name: 'Lewis', accent: 'gb', gender: 'm', grade: 'D+' },
  { id: 'bm_daniel', name: 'Daniel', accent: 'gb', gender: 'm', grade: 'D' },
];

export function voiceById(id: string): KokoroVoice | undefined {
  return KOKORO_VOICES.find(v => v.id === id);
}
