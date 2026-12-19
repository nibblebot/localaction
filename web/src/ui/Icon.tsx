// Icons come from one sprite (`public/icons.svg`), referenced by symbol id and sized by CSS.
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
  | 'guide'
  /** The area icons of `contract.json` → `icons`. */
  | `area-${AreaIconId}`;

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
