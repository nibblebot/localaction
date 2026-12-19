// The live preview under an add field (quick add, the view's add field): the `+area @person !date`
// codes typed so far as chips, or the first problem with them. The field names it in
// `aria-describedby` and is `aria-invalid` while it shows a problem.
import { For, Match, Show, Switch } from 'solid-js';
import type { Tables } from '../model/tree.ts';
import AreaMark from './AreaMark.tsx';
import { areaLabel, areaLook, dayLabel, rowName, type AreaLook } from './format.ts';
import Icon, { type IconName } from './Icon.tsx';
import { parseQuickAdd, type QuickAddParse } from './quickadd.ts';

/** One recognised code as its chip shows it. */
export interface CodeChip {
  /** What the code sets, read before the label by assistive technology. */
  kind: 'Area' | 'Assignee' | 'Date';
  label: string;
  icon: IconName;
  /** An area with a colour or an icon: its mark, shown instead of `icon`. */
  mark?: AreaLook;
}

/** The chips for a parse's codes, in a fixed order: area or Inbox, person or Unassigned, date. */
export function codeChips(parse: QuickAddParse, tables: Tables, today: string): CodeChip[] {
  if (!parse.ok) return [];
  const chips: CodeChip[] = [];
  if (parse.area === null) {
    chips.push({ kind: 'Area', label: 'Inbox', icon: 'inbox' });
  } else if (parse.area !== undefined) {
    const area = tables.areas[parse.area];
    const label = area ? areaLabel(tables, area) : 'Area';
    const mark = area && (area.color !== null || area.icon !== null) ? areaLook(area) : undefined;
    chips.push({ kind: 'Area', label, icon: 'area', ...(mark ? { mark } : {}) });
  }
  if (parse.assignee === null) {
    chips.push({ kind: 'Assignee', label: 'Unassigned', icon: 'person' });
  } else if (parse.assignee !== undefined) {
    const person = tables.people[parse.assignee];
    chips.push({ kind: 'Assignee', label: person ? rowName(person) : 'Person', icon: 'person' });
  }
  if (parse.date !== undefined) {
    chips.push({ kind: 'Date', label: dayLabel(parse.date, today), icon: 'calendar' });
  }
  return chips;
}

/** What an add field's preview shows: the first problem with its codes, else their chips. */
export interface CodePreviewContent {
  error: string | null;
  chips: CodeChip[];
}

/** The preview of typed `text`; null (show nothing) for blank text or text without codes. */
export function codePreview(
  text: string,
  tables: Tables,
  today: string,
): CodePreviewContent | null {
  if (text.trim() === '') return null;
  const parse = parseQuickAdd(text, tables, today);
  if (!parse.ok) return { error: parse.errors[0]?.message ?? 'Add a title', chips: [] };
  const chips = codeChips(parse, tables, today);
  return chips.length > 0 ? { error: null, chips } : null;
}

/** The preview element, `id`-ed for the field's `aria-describedby`; renders nothing for null. */
export default function CodePreview(props: { id: string; content: CodePreviewContent | null }) {
  return (
    <Switch>
      <Match when={props.content?.error}>
        {(message) => (
          <p id={props.id} class="code-preview field-error">
            {message()}
          </p>
        )}
      </Match>
      <Match when={props.content?.chips}>
        {(list) => (
          <p id={props.id} class="code-preview">
            <For each={list()} keyed={(chip) => chip.kind}>
              {(chip) => (
                <>
                  {/* A space between chips keeps them apart in the field's description. */}{' '}
                  <span class="chip quiet">
                    <span class="visually-hidden">{chip().kind}: </span>
                    <Show when={chip().mark} fallback={<Icon name={chip().icon} />}>
                      {(mark) => <AreaMark look={mark()} />}
                    </Show>
                    {chip().label}
                  </span>
                </>
              )}
            </For>
          </p>
        )}
      </Match>
    </Switch>
  );
}
