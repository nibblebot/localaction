// Chrome icons come from one sprite (`public/icons.svg`), referenced by symbol id and sized by
// CSS. Area icons are Lucide symbols in `public/lucide.svg`; see `LucideIcon`.
import type { AreaIconId } from '../contract.ts';

export type IconName =
  | 'area'
  | 'add'
  | 'menu'
  | 'search'
  | 'filter'
  | 'notes'
  | 'settings'
  | 'more'
  | 'chevron-right'
  | 'calendar'
  | 'close'
  | 'trash'
  | 'restore'
  | 'retry'
  | 'check'
  | 'person'
  | 'inbox'
  | 'alert'
  | 'keyboard'
  | 'view'
  | 'guide';

/**
 * A decorative icon; the control around it carries the accessible name. `color` (an area hue)
 * overrides the ink the surrounding CSS gives it.
 */
export default function Icon(props: { name: IconName; class?: string; color?: string | null }) {
  return (
    <svg
      class={['icon', props.class]}
      style={props.color ? { color: props.color } : undefined}
      aria-hidden="true"
    >
      <use href={`/icons.svg#${props.name}-icon`} />
    </svg>
  );
}

/** A Lucide area icon, drawn from `/lucide.svg` in the area's colour when `color` is set. */
export function LucideIcon(props: { name: AreaIconId; class?: string; color?: string | null }) {
  return (
    <svg
      class={['icon', props.class]}
      style={props.color ? { color: props.color } : undefined}
      aria-hidden="true"
    >
      <use href={`/lucide.svg#${props.name}`} />
    </svg>
  );
}
