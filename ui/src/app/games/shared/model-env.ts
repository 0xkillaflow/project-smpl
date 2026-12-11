// Общая настройка transformers.js для воркеров озвучки и распознавания:
// откуда брать модели, ONNX Runtime и где их хранить в браузере.
//
// Всё берётся с нашего сайта, а не со сторонних CDN:
//  * файлы моделей — с сервера, /api/models/… (server/internal/api/models.go). Раньше браузер
//    качал их с Hugging Face напрямую, а CDN HF работает неровно и из части сетей недоступен;
//    зависший запрос голоса подвешивал загрузку озвучки навсегда;
//  * ONNX Runtime (WASM, ~27 МБ) — из сборки сайта, /ort/ (копируется из node_modules,
//    см. assets в angular.json); по умолчанию transformers.js тянет его с cdn.jsdelivr.net.

import { env } from '@huggingface/transformers';
import { modelCache } from './model-cache';

/** Корень моделей на нашем сервере; дальше путь как на Hugging Face: {repo}/resolve/main/{файл}. */
export const MODELS_BASE = `${self.location.origin}/api/models/`;
const ORT_BASE = `${self.location.origin}/ort/`;
const ORT_CDN = /^https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@[^/]+\/dist\//;

export function setupModelEnv() {
  env.allowLocalModels = false;
  env.remoteHost = MODELS_BASE;
  // Свой кэш вместо Cache Storage: fp32-модели (310 МБ) туда не помещаются — см. model-cache.ts.
  env.useCustomCache = true;
  env.customCache = modelCache;
  // transformers.js при импорте уже выбрал сборку ORT под браузер (asyncify или обычную) и
  // записал её адрес на CDN — меняем только хост, сам выбор сборки оставляем его.
  const wasm = env.backends.onnx.wasm;
  const paths = wasm?.wasmPaths;
  if (wasm && paths && typeof paths === 'object') {
    wasm.wasmPaths = { mjs: rebase(paths.mjs), wasm: rebase(paths.wasm) };
  }
}

const rebase = (u: string | URL | undefined) => (u === undefined ? u : String(u).replace(ORT_CDN, ORT_BASE));
