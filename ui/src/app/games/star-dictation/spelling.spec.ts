import { describe, expect, it } from 'vitest';
import { Typing, spellings } from './spelling';

const typeAll = (t: Typing, s: string) => [...s].map(c => t.type(c));

describe('spellings', () => {
  it('основное написание первым, омофоны и брит./амер. — только с той же первой буквы', () => {
    expect(spellings('flour')).toEqual(['flour', 'flower']);
    expect(spellings('colour')).toEqual(['colour', 'color']);
    expect(spellings('right')).toEqual(['right', 'rite']); // write — другая первая буква, её игрок видит
    expect(spellings('grey', ['gray'])).toEqual(['grey', 'gray']);
    expect(spellings('ice cream')).toEqual(['ice cream']);
  });
});

describe('Typing', () => {
  it('принимает слово по буквам и сообщает о конце', () => {
    const t = new Typing('cat');
    expect(typeAll(t, 'cat')).toEqual(['ok', 'ok', 'done']);
    expect(t.done).toBe(true);
  });

  it('неверная буква не портит набранное и попадает в лог', () => {
    const t = new Typing('dog');
    expect(t.type('d')).toBe('ok');
    expect(t.type('x')).toBe('wrong');
    expect(typeAll(t, 'og')).toEqual(['ok', 'done']);
    expect(t.wrong).toBe(1);
    expect(t.log).toBe('d[x]og');
  });

  it('регистр не важен, первая буква показывается как в словаре', () => {
    const t = new Typing('Monday');
    expect(t.firstChar).toBe('M');
    expect(typeAll(t, 'MONDAY').at(-1)).toBe('done');
  });

  it('пробелы, дефисы и апострофы печатать не нужно', () => {
    const ice = new Typing('ice cream');
    expect(typeAll(ice, 'icecream').at(-1)).toBe('done');
    const shirt = new Typing('T-shirt');
    expect(typeAll(shirt, 'tshirt').at(-1)).toBe('done');
    expect(shirt.slotOfLetter(1)).toBe(2); // «s» — после дефиса
    const clock = new Typing("o'clock");
    expect(typeAll(clock, 'oclock').at(-1)).toBe('done');
  });

  it('по ходу набора переключается на омофон, если игрок пошёл по нему', () => {
    const t = new Typing('flour');
    expect(typeAll(t, 'flowe')).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(t.text).toBe('flower');
    expect(t.type('r')).toBe('done');
  });

  it('американское написание засчитывается за британское', () => {
    const t = new Typing('centre');
    expect(typeAll(t, 'center').at(-1)).toBe('done');
  });

  it('fits проверяет букву без изменения состояния', () => {
    const t = new Typing('apple');
    expect(t.fits('a')).toBe(true);
    expect(t.fits('b')).toBe(false);
    expect(t.typed).toBe('');
  });
});
