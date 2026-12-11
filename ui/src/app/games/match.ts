// Сопоставление распознанной речи со словами на экране.
//
// Whisper возвращает текст как есть: «Cat.», «Two», «7», «t-shirt», «color».
// Нам нужно понять, какое из падающих слов назвал игрок. Поэтому обе стороны
// приводятся к одной форме, а затем сравниваются с допусками:
//   1) нормализация: регистр, пунктуация, цифры → слова, британское → американское
//      написание (словарь Oxford британский, а Whisper .en пишет по-американски);
//   2) омофоны: Whisper не может отличить «flour» от «flower» на слух — засчитываем;
//   3) формы слова: cats / boxes / babies / walked / walking;
//   4) нечёткое совпадение (Левенштейн) для длинных слов — на случай, когда
//      модель слегка ошиблась в написании. Для коротких слов (≤ 3 букв) не
//      применяется: там одна буква — это уже другое слово (cat/cap).

export type Tolerance = 'strict' | 'normal' | 'lenient';

export interface MatchTarget {
  uid: number;
  accept: string[];
}

const FILLERS = new Set(['a', 'an', 'the', 'to', 'um', 'uh', 'uhm', 'umm', 'er', 'erm', 'ah', 'hmm', 'mm', 'oh', 'is', 'it', 'its', "it's", 'this', 'that', 'my', 'i', 'think', 'say', 'like', 'so', 'and', 'well']);

// Британское написание (как в словаре) → американское (как пишет Whisper .en).
const BR_US: Record<string, string> = {
  colour: 'color', coloured: 'colored', favour: 'favor', favourite: 'favorite', behaviour: 'behavior',
  humour: 'humor', honour: 'honor', neighbour: 'neighbor', neighbourhood: 'neighborhood', labour: 'labor',
  centre: 'center', theatre: 'theater', metre: 'meter', kilometre: 'kilometer', analyse: 'analyze',
  defence: 'defense', licence: 'license', offence: 'offense', practise: 'practice', jewellery: 'jewelry',
  programme: 'program', tyre: 'tire', grey: 'gray', mum: 'mom', traveller: 'traveler', dialogue: 'dialog',
  aeroplane: 'airplane', okay: 'ok',
};

// Группы слов, которые звучат одинаково: распознаватель выберет любое написание.
const HOMOPHONES: string[][] = [
  ['two', 'too'], ['four', 'for', 'fore'], ['eight', 'ate'], ['sea', 'see'], ['sun', 'son'], ['flour', 'flower'],
  ['right', 'write', 'rite'], ['here', 'hear'], ['meet', 'meat'], ['wait', 'weight'], ['wood', 'would'],
  ['night', 'knight'], ['piece', 'peace'], ['hole', 'whole'], ['sale', 'sail'], ['tail', 'tale'], ['pair', 'pear', 'pare'],
  ['bear', 'bare'], ['break', 'brake'], ['road', 'rode'], ['weak', 'week'], ['blue', 'blew'], ['new', 'knew'],
  ['one', 'won'], ['weather', 'whether'], ['steal', 'steel'], ['mail', 'male'], ['plane', 'plain'], ['buy', 'by', 'bye'],
  ['hour', 'our'], ['know', 'no'], ['eye', 'i'], ['tea', 'tee'], ['bee', 'be'], ['cell', 'sell'], ['sight', 'site', 'cite'],
  ['fair', 'fare'], ['deer', 'dear'], ['jeans', 'genes'], ['main', 'mane'], ['toe', 'tow'], ['not', 'knot'],
  ['wear', 'where'], ['their', 'there'], ['way', 'weigh'], ['wait', 'weight'], ['heel', 'heal'], ['hire', 'higher'],
  ['flu', 'flew'], ['root', 'route'], ['board', 'bored'], ['made', 'maid'], ['waste', 'waist'], ['pole', 'poll'],
  ['seen', 'scene'], ['sweet', 'suite'], ['tire', 'tyre'], ['allowed', 'aloud'], ['berry', 'bury'], ['ball', 'bawl'],
  ['grown', 'groan'], ['guest', 'guessed'], ['peak', 'peek'], ['principal', 'principle'], ['red', 'read'],
];
const HOMO = new Map<string, Set<string>>();
for (const g of HOMOPHONES) for (const w of g) {
  const s = HOMO.get(w) ?? new Set<string>();
  g.forEach(x => s.add(x));
  HOMO.set(w, s);
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ORDINALS: Record<string, string> = { '1st': 'first', '2nd': 'second', '3rd': 'third', '4th': 'fourth', '5th': 'fifth' };

/** Число цифрами → словами (Whisper часто пишет «7» вместо «seven»). */
function numberToWords(raw: string): string {
  const n = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(n)) return raw;
  if (n === 100) return 'hundred';
  if (n === 1000) return 'thousand';
  if (n === 1_000_000) return 'million';
  if (n === 1_000_000_000) return 'billion';
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
  return raw;
}

/** Текст → токены в канонической форме. */
export function tokenize(text: string): string[] {
  let t = text.toLowerCase().replace(/[’‘`]/g, "'");
  t = t.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' '); // [BLANK_AUDIO], (music), *cough*
  t = t.replace(/\b(\d+)(st|nd|rd|th)\b/g, (m) => ORDINALS[m] ?? m);
  t = t.replace(/\d[\d,]*/g, (m) => ' ' + numberToWords(m) + ' ');
  t = t.replace(/[-_/]/g, ' ').replace(/[^a-z' ]+/g, ' ');
  return t.split(/\s+/)
    .map(w => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean)
    .map(w => BR_US[w] ?? w);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Формы слова, которые засчитываем как само слово. */
// Окончания добавляются только там, где они грамматически возможны: иначе
// «car» + «d» совпало бы с «card», а это другое слово.
function inflections(w: string): string[] {
  const out = [w, w + 's', w + 'ing'];
  if (/(s|x|z|ch|sh|o)$/.test(w)) out.push(w + 'es');
  if (w.endsWith('e')) out.push(w + 'd', w.slice(0, -1) + 'ing');
  else out.push(w + 'ed');
  if (w.endsWith('y')) out.push(w.slice(0, -1) + 'ies', w.slice(0, -1) + 'ied');
  if (w.endsWith('f')) out.push(w.slice(0, -1) + 'ves');
  if (w.endsWith('fe')) out.push(w.slice(0, -2) + 'ves');
  return out;
}

function maxDistance(len: number, tol: Tolerance): number {
  if (tol === 'strict') return 0;
  if (tol === 'normal') return len >= 5 ? 1 : 0;
  return len >= 7 ? 2 : len >= 4 ? 1 : 0;
}

/** Совпадает ли фрагмент речи `heard` (склеенные токены) с вариантом `target`. */
export function wordMatches(heard: string, target: string, tol: Tolerance): boolean {
  if (!heard || !target) return false;
  if (inflections(target).includes(heard)) return true;
  if (HOMO.get(target)?.has(heard)) return true;
  // Омофон во множественном числе: «flowers» для «flour».
  for (const h of HOMO.get(target) ?? []) if (inflections(h).includes(heard)) return true;
  const d = maxDistance(target.length, tol);
  return d > 0 && Math.abs(heard.length - target.length) <= d && levenshtein(heard, target) <= d;
}

/**
 * Какие из целей названы в распознанном тексте. Можно назвать несколько
 * слов подряд («cat dog») — вернутся все совпавшие uid.
 */
export function matchTargets(text: string, targets: MatchTarget[], tol: Tolerance): number[] {
  const all = tokenize(text);
  const tokens = all.filter(w => !FILLERS.has(w));
  // Служебные слова выкидываем из речи, но если игрок назвал именно такое
  // слово («well», «like»), сравниваем и полный список токенов тоже.
  const variants = tokens.length === all.length ? [tokens] : [tokens, all];
  const hit: number[] = [];
  for (const t of targets) {
    const forms = t.accept.map(a => tokenize(a)).filter(f => f.length > 0);
    const ok = forms.some(form => variants.some(toks => {
      const want = form.join('');
      // Сравниваем склеенные без пробелов окна токенов: «icecream», «ice cream»,
      // «t shirt» и «tshirt» сходятся. Окно ±1 токен — Whisper иногда склеивает
      // или делит слова иначе, чем в словаре.
      for (const size of [form.length, form.length - 1, form.length + 1]) {
        if (size < 1) continue;
        for (let i = 0; i + size <= toks.length; i++) {
          if (wordMatches(toks.slice(i, i + size).join(''), want, tol)) return true;
        }
      }
      return false;
    }));
    if (ok) hit.push(t.uid);
  }
  return hit;
}

/**
 * Написания, которые на слух не отличить от слова: омофоны (flour/flower) и
 * британский/американский вариант (colour/color). Нужны «Звёздному диктанту»:
 * слово там пишут по звуку, и любое из них — честный ответ.
 */
export function soundAlikes(word: string): string[] {
  const w = word.toLowerCase();
  const out = new Set<string>(HOMO.get(w) ?? []);
  if (BR_US[w]) out.add(BR_US[w]);
  for (const [br, us] of Object.entries(BR_US)) if (us === w) out.add(br);
  out.delete(w);
  return [...out];
}

/** Похоже ли распознанное на «пустышку» Whisper (шум, тишина), которую не стоит показывать. */
export function isNoise(text: string): boolean {
  const t = tokenize(text).join(' ');
  return !t || /^(you|thank you|thanks|bye|thank you for watching|oh|uh|um|hmm|mm)$/.test(t);
}
