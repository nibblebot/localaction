// A person's avatar: their cropped photo, or their initials when they have none. Decorative: the
// person's name always sits beside it (or in the control around it), so it is hidden from
// assistive technology, and the initials are drawn by CSS (`data-initials`) so they stay out of
// the text of the row, chip, or option around it.
import type { Person } from '../contract.ts';
import { initials } from './format.ts';

export default function Avatar(props: {
  person: Pick<Person, 'name' | 'avatar'>;
  /**
   * `small` (chips, pickers; the default), `medium` (navigation and task rows), or `large` (the
   * person's header).
   */
  size?: 'small' | 'medium' | 'large';
}) {
  return (
    <span
      class={['avatar', props.size ?? 'small']}
      data-initials={props.person.avatar === null ? initials(props.person.name) : undefined}
      aria-hidden="true"
    >
      {props.person.avatar !== null && <img src={props.person.avatar} alt="" draggable={false} />}
    </span>
  );
}
