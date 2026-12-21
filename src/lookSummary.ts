import { t, type I18nKey } from './i18n';
import type { Look } from './looks';
import { isDress, type Outfit } from './outfit';

const colorKeys: Record<string, I18nKey> = {
  '#ffffff': 'color.white',
  '#ff8fab': 'color.pink',
  '#7cc7ff': 'color.sky',
  '#8fe3c0': 'color.mint',
  '#c9a7ff': 'color.lavender',
  '#ffd166': 'color.yellow',
  '#3a4152': 'color.slate',
  '#44557a': 'color.denim',
  '#2f3542': 'color.charcoal',
  '#e8e2d6': 'color.cream',
  '#a83c46': 'color.red',
  '#5e2233': 'color.burgundy',
  '#26262b': 'color.black',
  '#7c4a2d': 'color.brown',
  '#3d5a80': 'color.steel',
  '#d8b25c': 'color.gold',
  '#b03050': 'color.berry',
  '#2e5e4e': 'color.forest',
  '#f2a65a': 'color.apricot',
  '#5b4a68': 'color.plum',
  '#8a6642': 'color.camel',
  '#606c38': 'color.olive',
  '#c0c6cc': 'color.silver',
  '#b08954': 'color.tan',
  '#2c3a55': 'color.navy',
  '#7a2e3a': 'color.wine',
  '#6b7250': 'color.khaki',
};

export function colorName(color: string): string {
  const key = colorKeys[color];
  return key ? t(key) : color;
}

export interface LookSegment {
  label: string;
  color?: string;
}

/** Match the visible layers on stage and on the share card. */
export function lookSegments(o: Look): LookSegment[] {
  const items: LookSegment[] = [{ label: t(`top.${o.topStyle}`), color: o.topColor }];
  if (o.outerStyle !== 'none') {
    items.push({ label: t(`outer.${o.outerStyle}`), color: o.outerColor });
  }
  if (o.bottomStyle !== 'none' && !isDress(o.topStyle)) {
    items.push({ label: t(`bottom.${o.bottomStyle}`), color: o.bottomColor });
  }
  items.push({ label: t(`shoe.${o.shoeStyle}`), color: o.shoeColor });
  if (o.hat !== 'none') items.push({ label: t(`hat.${o.hat}`) });
  if (o.glasses !== 'none') items.push({ label: t(`glasses.${o.glasses}`) });
  if (o.accessory !== 'none') items.push({ label: t(`accessory.${o.accessory}`) });
  return items;
}

export function segmentText({ label, color }: LookSegment): string {
  return color ? `${label} (${colorName(color)})` : label;
}

export function lookSummaryText(look: Look): string {
  return lookSegments(look).map(segmentText).join(' ・ ');
}

export function personHeight(person: Outfit): string {
  return `${t('ui.height')} ${Math.round(person.character.height * 100)} cm`;
}

function normalizeSearch(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/(\d)\s*cm\b/g, '$1 cm');
}

/** Index only what the row displays, not the seed or hidden layers. */
export function lookSearchText(name: string, look: Look): string {
  return normalizeSearch(`${name} ${lookSummaryText(look)}`);
}

export function personSearchText(person: Outfit): string {
  return lookSearchText(`${person.name || t('ui.unnamed')} ${personHeight(person)}`, person);
}

export function summaryFilter(query: string): (text: string) => boolean {
  const terms = normalizeSearch(query).split(/\s+/);
  return text => terms.every(term => text.includes(term));
}
