// Логика набора слова в «Звёздном диктанте» — отдельно от движка, чтобы её
// можно было проверить тестами без canvas.
//
// Слово набирается по буквам, и каждая буква проверяется сразу (снаряд либо
// ложится в ячейку, либо отскакивает). Принимаем не только основное написание:
//   • варианты из админки (grey/gray), если начинаются с той же буквы;
//   • то, что на слух не отличить: омофоны (flour/flower) и британское/американское
//     написание (colour/color) — тоже с той же первой буквы, ведь её игрок видит.
// Пробелы, дефисы и апострофы (ice cream, T-shirt, o'clock) печатать не нужно:
// они уже стоят на своих местах, игрок набирает только буквы.

import { soundAlikes } from '../match';

/** Ячейка на астероиде: буква, которую нужно набрать, или готовый знак. */
export interface Slot {
  ch: string;
  letter: boolean;
}

interface Candidate {
  text: string;
  letters: string;
  slots: Slot[];
}

const isLetter = (c: string) => /[a-z]/i.test(c);
const lettersOf = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

function candidate(text: string): Candidate {
  return { text, letters: lettersOf(text), slots: [...text].map(ch => ({ ch, letter: isLetter(ch) })) };
}

/** Все допустимые написания, основное — первым. */
export function spellings(en: string, alts: string[] = []): string[] {
  const first = lettersOf(en)[0];
  const out = [en];
  // Только однословные омофоны: для «ice cream» и т. п. их нет и быть не может.
  const alike = /^[a-z]+$/i.test(en) ? soundAlikes(en) : [];
  for (const v of [...alts, ...alike]) {
    const l = lettersOf(v);
    if (l && l[0] === first && !out.some(o => lettersOf(o) === l)) out.push(v);
  }
  return out;
}

export type TypeResult = 'ok' | 'done' | 'wrong';

export class Typing {
  private readonly cands: Candidate[];
  private active: Candidate;
  /** Верно набранные буквы (без пробелов и дефисов). */
  typed = '';
  /** Вся история нажатий с ошибками в скобках: «ap[x]ple» — для статистики. */
  log = '';
  wrong = 0;

  constructor(en: string, alts: string[] = []) {
    this.cands = spellings(en, alts).map(candidate);
    this.active = this.cands[0];
  }

  /** Написание, к которому сейчас ведёт набор (может смениться на омофон). */
  get text(): string { return this.active.text; }
  get slots(): Slot[] { return this.active.slots; }
  get letters(): string { return this.active.letters; }
  /** Первая буква в исходном регистре (Monday → «M»): её игрок видит с самого начала. */
  get firstChar(): string { return this.active.slots.find(s => s.letter)?.ch ?? ''; }
  get done(): boolean { return this.typed.length > 0 && this.typed === this.active.letters; }

  /** Подходит ли буква следующей — без изменения состояния (для выбора цели). */
  fits(ch: string): boolean {
    const next = this.typed + ch.toLowerCase();
    return this.cands.some(c => c.letters.startsWith(next));
  }

  type(ch: string): TypeResult {
    const c = ch.toLowerCase();
    if (!/^[a-z]$/.test(c) || this.done) return 'wrong';
    const next = this.typed + c;
    // Порядок важен: основное написание приоритетнее, омофон берём, только если
    // игрок пошёл именно по нему (flo-u → flour, flo-w → flower).
    const hit = this.cands.find(x => x.letters.startsWith(next));
    if (!hit) {
      this.wrong++;
      this.log += `[${c}]`;
      return 'wrong';
    }
    this.active = hit;
    this.typed = next;
    this.log += c;
    return this.done ? 'done' : 'ok';
  }

  /** Индекс ячейки (в slots) для n-й набранной буквы, считая с нуля. */
  slotOfLetter(n: number): number {
    let k = -1;
    for (let i = 0; i < this.active.slots.length; i++) {
      if (this.active.slots[i].letter && ++k === n) return i;
    }
    return this.active.slots.length - 1;
  }
}
