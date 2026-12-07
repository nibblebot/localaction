// Icons come from one sprite (`public/icons.svg`), referenced by symbol id and sized by CSS.
export type IconName =
  | 'area'
  | 'project'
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

/** A decorative icon; the control around it carries the accessible name. */
export default function Icon(props: { name: IconName; class?: string }) {
  return (
    <svg class={['icon', props.class]} aria-hidden="true">
      <use href={`/icons.svg#${props.name}-icon`} />
    </svg>
  );
}
