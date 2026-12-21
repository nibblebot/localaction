// Search over the Lucide area icon set: the contract's icons plus Lucide's tags as keywords.
import { AREA_ICONS, type AreaIconId } from '../contract.ts';
import keywordsJson from '../lucide-keywords.json';
import { rankEntries, type Rankable } from './rank.ts';

export interface IconChoice extends Rankable {
  id: AreaIconId;
  label: string;
  keywords: string;
}

const KEYWORDS = keywordsJson as Readonly<Record<string, string>>;

/** Every area icon in contract order, with its Lucide tags as search keywords. */
export const ICON_CHOICES: readonly IconChoice[] = AREA_ICONS.map((icon) => ({
  ...icon,
  keywords: KEYWORDS[icon.id] ?? '',
}));

/** The icons matching `query`, best first; an empty query keeps contract (alphabetical) order. */
export function searchIcons(query: string): IconChoice[] {
  return rankEntries(ICON_CHOICES, query);
}
