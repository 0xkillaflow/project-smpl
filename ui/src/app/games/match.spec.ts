import { describe, expect, it } from 'vitest';
import { isNoise, matchTargets, tokenize, wordMatches } from './match';

const t = (uid: number, ...accept: string[]) => ({ uid, accept });

describe('tokenize', () => {
  it('нормализует регистр, пунктуацию, цифры и британское написание', () => {
    expect(tokenize('Cat.')).toEqual(['cat']);
    expect(tokenize('7')).toEqual(['seven']);
    expect(tokenize('21')).toEqual(['twenty', 'one']);
    expect(tokenize('1st')).toEqual(['first']);
    expect(tokenize('Colour!')).toEqual(['color']);
    expect(tokenize('T-shirt')).toEqual(['t', 'shirt']);
    expect(tokenize('[BLANK_AUDIO]')).toEqual([]);
  });
});

describe('matchTargets', () => {
  const screen = [t(1, 'cat'), t(2, 'ice cream'), t(3, 'T-shirt'), t(4, 'flour'), t(5, 'seven'), t(6, 'colour'), t(7, 'car'), t(8, 'umbrella'), t(9, 'well')];

  it('точное слово и с артиклем', () => {
    expect(matchTargets('Cat.', screen, 'normal')).toEqual([1]);
    expect(matchTargets('a cat', screen, 'normal')).toEqual([1]);
  });
  it('составные слова в любом написании', () => {
    expect(matchTargets('Ice cream.', screen, 'normal')).toEqual([2]);
    expect(matchTargets('icecream', screen, 'normal')).toEqual([2]);
    expect(matchTargets('t-shirt', screen, 'normal')).toEqual([3]);
    expect(matchTargets('tshirt', screen, 'normal')).toEqual([3]);
  });
  it('омофоны, цифры и американское написание', () => {
    expect(matchTargets('Flower.', screen, 'normal')).toEqual([4]);
    expect(matchTargets('7', screen, 'normal')).toEqual([5]);
    expect(matchTargets('Color', screen, 'normal')).toEqual([6]);
  });
  it('несколько слов за раз', () => {
    expect(matchTargets('cat car', screen, 'normal').sort()).toEqual([1, 7]);
  });
  it('не путает короткие слова', () => {
    expect(matchTargets('card', screen, 'normal')).toEqual([]);
    expect(matchTargets('cap', screen, 'lenient')).toEqual([]);
    expect(matchTargets('cars', screen, 'normal')).toEqual([7]);
  });
  it('допуск опечатки распознавания для длинных слов', () => {
    expect(matchTargets('umbrela', screen, 'normal')).toEqual([8]);
    expect(matchTargets('umbrela', screen, 'strict')).toEqual([]);
  });
  it('служебное слово, если именно оно на экране', () => {
    expect(matchTargets('Well.', screen, 'normal')).toEqual([9]);
  });
});

describe('wordMatches / isNoise', () => {
  it('формы слова', () => {
    expect(wordMatches('babies', 'baby', 'strict')).toBe(true);
    expect(wordMatches('boxes', 'box', 'strict')).toBe(true);
    expect(wordMatches('knives', 'knife', 'strict')).toBe(true);
  });
  it('типичные галлюцинации Whisper на тишине', () => {
    expect(isNoise('Thank you.')).toBe(true);
    expect(isNoise(' you')).toBe(true);
    expect(isNoise('cat')).toBe(false);
  });
});
