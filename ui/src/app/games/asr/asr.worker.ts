/// <reference lib="webworker" />
// Распознавание речи (Whisper) в Web Worker: модель весит десятки мегабайт и
// считает сотни миллисекунд — в основном потоке это подвешивало бы игру.
//
// Протокол сообщений:
//   → { type: 'load', model: 'tiny.en' | 'base.en' | 'small.en' }
//   ← { type: 'progress', loaded, total }     скачивание файлов модели
//   ← { type: 'ready', model, device }
//   → { type: 'transcribe', id, audio: Float32Array (16 кГц, моно) }
//   ← { type: 'result', id, text, ms }
//   ← { type: 'error', message, id? }

import { pipeline } from '@huggingface/transformers';
import { setupModelEnv } from '../shared/model-env';

// ONNX-версии Whisper от onnx-community — через наш сервер, который держит их копию
// (см. model-env.ts); после первой загрузки они лежат в кэше браузера и работают офлайн.
setupModelEnv();

type Transcriber = (audio: Float32Array, opts?: Record<string, unknown>) => Promise<{ text: string } | { text: string }[]>;

let current: { model: string; pipe: Transcriber; device: string } | null = null;
let loading: Promise<void> | null = null;

async function hasWebGPU(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function load(model: string) {
  if (current?.model === model) {
    postMessage({ type: 'ready', model, device: current.device });
    return;
  }
  const id = `onnx-community/whisper-${model}`;
  const progress_callback = (p: { status: string; loaded?: number; total?: number }) => {
    // progress_total — суммарный прогресс по всем файлам модели (transformers.js v4).
    if (p.status === 'progress_total') postMessage({ type: 'progress', loaded: p.loaded ?? 0, total: p.total ?? 0 });
  };
  // На WebGPU энкодер в fp32 (в fp16/q4 Whisper заметно теряет точность), декодер в q4;
  // на CPU (WASM) — q8: это в разы быстрее fp32 при почти той же точности.
  const attempts: { device: 'webgpu' | 'wasm'; dtype: unknown }[] = [];
  if (await hasWebGPU()) attempts.push({ device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' } });
  attempts.push({ device: 'wasm', dtype: 'q8' });

  let lastErr: unknown;
  for (const a of attempts) {
    try {
      const pipe = (await pipeline('automatic-speech-recognition', id, {
        device: a.device,
        dtype: a.dtype as never,
        progress_callback,
      })) as unknown as Transcriber;
      // Прогрев: первый прогон компилирует шейдеры/графы и занимает заметно дольше.
      await pipe(new Float32Array(16000));
      current = { model, pipe, device: a.device };
      postMessage({ type: 'ready', model, device: a.device });
      return;
    } catch (e) {
      lastErr = e; // WebGPU есть не везде и не всегда работает — пробуем CPU
    }
  }
  throw lastErr;
}

addEventListener('message', async ({ data }: MessageEvent) => {
  try {
    if (data.type === 'load') {
      loading = load(data.model).finally(() => (loading = null));
      await loading;
    } else if (data.type === 'transcribe') {
      if (loading) await loading;
      if (!current) throw new Error('Модель не загружена');
      const t0 = performance.now();
      const out = await current.pipe(data.audio as Float32Array);
      const text = (Array.isArray(out) ? out.map(o => o.text).join(' ') : out.text) || '';
      postMessage({ type: 'result', id: data.id, text: text.trim(), ms: Math.round(performance.now() - t0) });
    }
  } catch (e) {
    postMessage({ type: 'error', id: data.id, message: e instanceof Error ? e.message : String(e) });
  }
});
