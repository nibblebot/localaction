// An area's mark wherever the area appears (navigation, group heads, pickers, the area header):
// its icon drawn in the area colour, or, without an icon, the colour dot as before.
import { Show } from 'solid-js';
import type { AreaLook } from './format.ts';
import { LucideIcon } from './Icon.tsx';

/** Decorative; `large` is the area header's size, where a colourless dot shows dashed. */
export default function AreaMark(props: { look: AreaLook; large?: boolean }) {
  return (
    <Show
      when={props.look.icon}
      fallback={
        <span
          class={['dot', { large: props.large, empty: props.large && props.look.hex === null }]}
          style={{ background: props.look.hex ?? 'transparent' }}
          aria-hidden="true"
        />
      }
    >
      {(icon) => (
        <LucideIcon
          name={icon()}
          class={props.large ? 'area-icon large' : 'area-icon'}
          color={props.look.hex}
        />
      )}
    </Show>
  );
}
