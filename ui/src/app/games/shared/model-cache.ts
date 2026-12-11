// Кэш файлов нейросетей для transformers.js (подключается в воркерах через env.customCache).
//
// Сам transformers.js кладёт файлы в Cache Storage, но в Chromium одна запись там не может быть
// больше 256 МиБ: проверено, что 255,99 МиБ сохраняются, а на 256 МиБ put падает с
// «Unexpected internal error». Kokoro fp32 весит 310 МБ, q4 — 291 МБ, энкодер Whisper small — ~350 МБ:
// такие файлы молча не кэшировались и скачивались заново при каждом заходе.
// Поэтому крупные файлы кладём в OPFS (приватную файловую систему сайта) — там предела нет,
// а мелкие, как и раньше, в Cache Storage под тем же именем, чтобы уже скачанное не пропало.

const CACHE_NAME = 'transformers-cache'; // имя по умолчанию в transformers.js
const OPFS_DIR = 'model-cache';
/** С запасом ниже предела Chromium: Content-Length бывает неточным у сжатых ответов. */
const BIG = 200 * 1024 * 1024;

const fileName = (key: string) => encodeURIComponent(key);
// Метка пишется только после полной записи файла: оборванная загрузка не выдаст себя за модель.
const doneName = (key: string) => fileName(key) + '.done';

async function opfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return null; // нет OPFS (старый браузер, приватный режим) — живём на одном Cache Storage
  }
}

async function opfsFile(key: string): Promise<File | null> {
  const dir = await opfsDir();
  if (!dir) return null;
  try {
    await dir.getFileHandle(doneName(key));
    return await (await dir.getFileHandle(fileName(key))).getFile();
  } catch {
    return null;
  }
}

async function writeOpfs(key: string, response: Response): Promise<boolean> {
  const dir = await opfsDir();
  if (!dir || !response.body) return false;
  const fh = await dir.getFileHandle(fileName(key), { create: true });
  // Потоковая запись есть не везде (Safari до 26 умеет только синхронный доступ) —
  // там просто остаёмся без кэша для крупных файлов, как было раньше.
  if (typeof fh.createWritable !== 'function') return false;
  await dir.removeEntry(doneName(key)).catch(() => undefined);
  const out = await fh.createWritable();
  await response.body.pipeTo(out); // pipeTo сам закрывает файл, и только тогда данные видны
  await dir.getFileHandle(doneName(key), { create: true });
  return true;
}

async function matchOne(key: string): Promise<Response | undefined> {
  try {
    const hit = await (await caches.open(CACHE_NAME)).match(key);
    if (hit) return hit;
  } catch {
    /* Cache Storage недоступен — посмотрим в OPFS */
  }
  const file = await opfsFile(key);
  return file ? new Response(file, { headers: { 'content-length': String(file.size) } }) : undefined;
}

/**
 * Тот же файл под старым адресом: раньше модели качались прямо с Hugging Face,
 * теперь — с нашего сервера (/api/models/… повторяет путь HF). Без этого у тех, кто
 * уже скачал 310 МБ, модель скачалась бы ещё раз.
 */
function legacyKey(key: string): string | null {
  const i = key.indexOf('/api/models/');
  return i < 0 ? null : 'https://huggingface.co/' + key.slice(i + '/api/models/'.length);
}

export const modelCache = {
  async match(key: string): Promise<Response | undefined> {
    const hit = await matchOne(key);
    if (hit) return hit;
    const old = legacyKey(key);
    return old ? matchOne(old) : undefined;
  },

  async put(key: string, response: Response): Promise<void> {
    // Никогда не бросаем: transformers.js не везде ловит ошибки кэша, а модель к этому
    // моменту уже скачана — без кэша она просто скачается снова в следующий раз.
    try {
      const size = Number(response.headers.get('content-length')) || 0;
      if (size >= BIG && (await writeOpfs(key, response))) return;
      await (await caches.open(CACHE_NAME)).put(key, response);
    } catch (e) {
      console.warn('[model-cache] не удалось сохранить', key, e);
    }
  },

  /**
   * Удалить все файлы, чей адрес содержит `fragment`. Нужен, когда модель перестаёт
   * работать в браузере (озвучка Kokoro переехала на сервер): иначе сотни мегабайт
   * так и лежали бы на устройстве ученика. Возвращает, сколько файлов удалено.
   */
  async purge(fragment: string): Promise<number> {
    let n = 0;
    try {
      const cache = await caches.open(CACHE_NAME);
      for (const req of await cache.keys()) {
        if (req.url.includes(fragment) && (await cache.delete(req))) n++;
      }
    } catch {
      /* Cache Storage недоступен — чистим только OPFS */
    }
    const dir = await opfsDir();
    if (!dir) return n;
    const enc = fileName(fragment);
    const names: string[] = [];
    for await (const name of dir.keys()) if (name.includes(enc)) names.push(name);
    for (const name of names) {
      await dir.removeEntry(name).then(() => n++, () => undefined);
    }
    return n;
  },

  /** Есть ли в кэше хоть один файл, чей адрес содержит `fragment` (например, любой вариант весов). */
  async has(fragment: string): Promise<boolean> {
    try {
      const keys = await (await caches.open(CACHE_NAME)).keys();
      if (keys.some(r => r.url.includes(fragment))) return true;
    } catch {
      /* смотрим OPFS */
    }
    const dir = await opfsDir();
    if (!dir) return false;
    const enc = fileName(fragment);
    for await (const name of dir.keys()) {
      if (name.endsWith('.done') && name.includes(enc)) return true;
    }
    return false;
  },
};
