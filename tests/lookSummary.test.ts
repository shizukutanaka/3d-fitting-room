import { afterEach, describe, expect, it } from 'vitest';
import { getLang, LANGS, setLang, t } from '../src/i18n';
import { colorName, lookSegments, lookSummaryText } from '../src/lookSummary';
import { BOTTOM_COLORS, DEFAULT_OUTFIT, OUTER_COLORS, SHOE_COLORS, TOP_COLORS } from '../src/outfit';

const original = getLang();
afterEach(() => setLang(original));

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
