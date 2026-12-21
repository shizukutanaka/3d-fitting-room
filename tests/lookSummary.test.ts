import { afterEach, describe, expect, it } from 'vitest';
import { getLang, LANGS, setLang, t } from '../src/i18n';
import { colorName, lookSearchText, lookSegments, lookSummaryText, personHeight, personSearchText, summaryFilter } from '../src/lookSummary';
import { BOTTOM_COLORS, DEFAULT_OUTFIT, OUTER_COLORS, SHOE_COLORS, TOP_COLORS } from '../src/outfit';

const original = getLang();
afterEach(() => setLang(original));

describe('people list', () => {
  const person = {
    ...DEFAULT_OUTFIT, name: 'ミナ A', character: { ...DEFAULT_OUTFIT.character, height: 1.675 },
    topStyle: 'dress', topColor: '#ffd166', bottomStyle: 'pants', bottomColor: '#8fe3c0',
  } as const;

  it('combines a partial name, rounded height, clothing and color across character widths', () => {
    setLang('ja');
    const text = personSearchText(person);
    expect(personHeight(person)).toBe('身長 168 cm');
    expect(summaryFilter('  黄　ﾐﾅ  ａ  １６８cm ワンピ  ')(text)).toBe(true);
    expect(summaryFilter('ミナ 167')(text)).toBe(false);
    expect(summaryFilter('   ')(text)).toBe(true);
    expect(summaryFilter('ミナ 黄')(personSearchText({ ...person, topColor: '#ff8fab' }))).toBe(false);
  });

  it('excludes hidden garments and their colors', () => {
    setLang('en');
    const text = personSearchText(person);
    expect(summaryFilter('YELLOW dress')(text)).toBe(true);
    expect(summaryFilter('pants')(text)).toBe(false);
    expect(summaryFilter('mint')(text)).toBe(false);
  });

  it.each(LANGS)('matches the visible unnamed label and localized outfit in %s', lang => {
    setLang(lang);
    const text = personSearchText({ ...person, name: '' });
    expect(summaryFilter(`${t('ui.unnamed')} ${t('top.dress')} ${t('color.yellow')}`)(text)).toBe(true);
  });
});

describe('saved look search', () => {
  const dress = {
    ...DEFAULT_OUTFIT, name: 'Private', topStyle: 'dress', topColor: '#ffd166',
    bottomStyle: 'pants', bottomColor: '#8fe3c0', hat: 'cap',
  } as const;

  it.each(LANGS)('finds a named look by the visible clothes, accessories and colors in %s', lang => {
    setLang(lang);
    const filter = summaryFilter(`ＲＡＩＮ　${t('color.yellow')} ${t('top.dress')} ${t('hat.cap')}`);
    expect(filter(lookSearchText('Rain A', dress))).toBe(true);
    expect(filter(lookSearchText('Winter', dress))).toBe(false);
    expect(filter(lookSearchText('Rain A', { ...dress, topColor: '#ff8fab' }))).toBe(false);
  });

  it('ignores the wearer, hidden items, palette codes and non-visible colors', () => {
    setLang('en');
    const text = lookSearchText('Summer', dress);
    for (const term of ['private', 'height', 'pants', 'mint', '#ffd166']) {
      expect(summaryFilter(term)(text)).toBe(false);
    }
  });
});

describe('visible clothing descriptions', () => {
  it.each(LANGS)('has distinct readable palette names in %s', lang => {
    setLang(lang);
    const palette = new Set([...TOP_COLORS, ...OUTER_COLORS, ...BOTTOM_COLORS, ...SHOE_COLORS]);
    const names = [...palette].map(colorName);
    expect(names.every(name => name && !name.startsWith('#'))).toBe(true);
    expect(new Set(names).size).toBe(palette.size);
  });

  it('distinguishes otherwise identical outfits and reflects language changes', () => {
    const sky = { ...DEFAULT_OUTFIT, topColor: '#7cc7ff' };
    setLang('ja');
    expect(lookSummaryText(DEFAULT_OUTFIT)).toContain('ピンク');
    expect(lookSummaryText(sky)).toContain('水色');
    setLang('en');
    expect(lookSummaryText(sky)).toContain('Sky blue');
    expect(lookSummaryText(sky)).not.toContain('#');
  });

  it('describes each visible layer and does not assign palette colors to accessories', () => {
    const outfit = { ...DEFAULT_OUTFIT, outerStyle: 'coat', bottomStyle: 'pants', hat: 'cap' } as const;
    expect(lookSegments(outfit)).toEqual([
      { label: t('top.tee'), color: outfit.topColor },
      { label: t('outer.coat'), color: outfit.outerColor },
      { label: t('bottom.pants'), color: outfit.bottomColor },
      { label: t('shoe.flats'), color: outfit.shoeColor },
      { label: t('hat.cap') },
    ]);
  });

  it.each(['dress', 'dressLong'] as const)('omits hidden bottoms and absent outerwear with %s', topStyle => {
    const outfit = { ...DEFAULT_OUTFIT, topStyle, bottomStyle: 'pants' } as const;
    expect(lookSegments(outfit).map(item => item.color)).toEqual([outfit.topColor, outfit.shoeColor]);
    expect(lookSummaryText(outfit)).toBe(lookSummaryText({ ...outfit, bottomColor: '#ffd166' }));
  });
});
