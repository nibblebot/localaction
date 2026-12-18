// Pickers for actions that take a value: date (native date input plus quick picks), person
// (search, or create a new person), colour (the contract palette), move-to (Inbox, an area, or
// under another item), and nest-in (the area an area goes inside, or the top level).
import { createMemo, createSignal, For, Show, useContext } from 'solid-js';
import {
  areaNestTargets,
  checkAction,
  moveUnderTargets,
  type EntityRef,
} from '../actions/index.ts';
import { COLORS } from '../contract.ts';
import { effectiveAreaId } from '../model/tree.ts';
import { addDays, weekStart } from '../views/index.ts';
import { AppContext } from './app.ts';
import Combobox, { type ComboOption } from './Combobox.tsx';
import Dialog, { DialogHeader } from './Dialog.tsx';
import {
  areaLabel,
  colorHex,
  itemTitle,
  liveAreas,
  refName,
  rowName,
  shortDayLabel,
} from './format.ts';
import { rankEntries, type Rankable } from './rank.ts';

export function DatePicker(props: { target: EntityRef }) {
  const app = useContext(AppContext);
  const item = () => app.tables.items[props.target.id];
  const name = () => refName(app.tables, props.target) ?? 'Untitled';
  const today = (): string => app.today();
  const picks = (): { label: string; day: string }[] => [
    { label: 'Today', day: today() },
    { label: 'Tomorrow', day: addDays(today(), 1) },
    { label: 'Next week', day: addDays(weekStart(today()), 7) },
  ];
  let input!: HTMLInputElement;
  const set = (day: string): void => app.finish('date.set', props.target, { date: day });
  return (
    <Dialog label="Set date" class="sheet small" onClose={() => app.closeDialog()}>
      <DialogHeader title={`Date for “${name()}”`} onClose={() => app.closeDialog()} />
      <form
        class="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (input.value !== '') set(input.value);
        }}
      >
        <div class="quick-picks">
          <For each={picks()}>
            {(pick) => (
              <button type="button" class="button" onClick={() => set(pick.day)}>
                {pick.label}
                <span class="muted">{shortDayLabel(pick.day)}</span>
              </button>
            )}
          </For>
          <Show when={item()?.date}>
            <button
              type="button"
              class="button"
              onClick={() => {
                const target = props.target;
                app.closeDialog();
                app.invoke('date.clear', target);
              }}
            >
              Clear
            </button>
          </Show>
        </div>
        <label class="field">
          <span>Date</span>
          <input
            ref={(el) => (input = el)}
            type="date"
            aria-label="Date"
            value={item()?.date ?? today()}
            required
            autofocus
          />
        </label>
        <div class="dialog-actions">
          <button type="submit" class="button primary">
            Set date
          </button>
        </div>
      </form>
    </Dialog>
  );
}

type Option = ComboOption & Rankable;

export function PersonPicker(props: { target: EntityRef }) {
  const app = useContext(AppContext);
  const [query, setQuery] = createSignal('');
  const name = () => refName(app.tables, props.target) ?? 'Untitled';
  const options = createMemo((): Option[] => {
    const current = app.tables.items[props.target.id]?.assignee_id ?? null;
    const people = Object.values(app.tables.people)
      .filter((p) => p.deleted_at === null)
      .sort((a, b) => a.name.localeCompare(b.name));
    const q = query().trim();
    const found: Option[] = rankEntries(
      people.map((person) => ({
        id: person.id,
        label: rowName(person),
        icon: 'person' as const,
        detail: person.id === current ? 'Assigned' : undefined,
        run: () =>
          person.id === current
            ? app.closeDialog()
            : app.finish('assignee.set', props.target, { assignee_id: person.id }),
      })),
      q,
    );
    if (q !== '' && !people.some((p) => p.name.trim().toLowerCase() === q.toLowerCase())) {
      found.push({
        id: 'create',
        label: `New person “${q}”`,
        icon: 'add',
        group: 'Create',
        run: () => {
          const target = props.target;
          app.closeDialog();
          app.assignNewPerson(target, q);
        },
      });
    }
    if (current !== null && q === '') {
      found.push({
        id: 'unassign',
        label: 'Unassign',
        icon: 'close',
        group: 'Clear',
        run: () => {
          const target = props.target;
          app.closeDialog();
          app.invoke('assignee.clear', target);
        },
      });
    }
    return found;
  });
  return (
    <Dialog label="Assign" class="sheet picker" onClose={() => app.closeDialog()}>
      <DialogHeader title={`Assign “${name()}”`} onClose={() => app.closeDialog()} />
      <Combobox
        label="Person"
        placeholder="Search people or type a new name…"
        query={query()}
        onQuery={setQuery}
        options={options()}
        empty="No people yet. Type a name to add one."
        mac={app.mac}
      />
    </Dialog>
  );
}

export function ColorPicker(props: { target: EntityRef }) {
  const app = useContext(AppContext);
  const area = () => app.tables.areas[props.target.id];
  const name = () => refName(app.tables, props.target) ?? 'Untitled';
  return (
    <Dialog label="Change colour" class="sheet small" onClose={() => app.closeDialog()}>
      <DialogHeader title={`Colour of “${name()}”`} onClose={() => app.closeDialog()} />
      <div class="swatches" role="group" aria-label="Colours">
        <For each={COLORS}>
          {(color) => (
            <button
              type="button"
              class="swatch"
              aria-pressed={area()?.color === color.id ? 'true' : 'false'}
              onClick={() => app.finish('color.set', props.target, { color: color.id })}
            >
              <span class="dot large" style={{ background: color.hex }} aria-hidden="true" />
              {color.label}
            </button>
          )}
        </For>
        <button
          type="button"
          class="swatch"
          aria-pressed={area()?.color === null ? 'true' : 'false'}
          onClick={() => app.finish('color.set', props.target, { color: null })}
        >
          <span class="dot large empty" aria-hidden="true" />
          No colour
        </button>
      </div>
    </Dialog>
  );
}

export function MovePicker(props: { target: EntityRef; area: boolean; under: boolean }) {
  const app = useContext(AppContext);
  const [query, setQuery] = createSignal('');
  const name = () => refName(app.tables, props.target) ?? 'Untitled';
  const options = createMemo((): Option[] => {
    const tables = app.tables;
    const item = tables.items[props.target.id];
    if (!item) return [];
    const out: Option[] = [];
    if (props.area) {
      if (item.area_id !== null) {
        out.push({
          id: 'inbox',
          label: 'Inbox',
          icon: 'inbox',
          group: 'Areas',
          run: () => app.finish('area.move', props.target, { area_id: null }),
        });
      }
      for (const area of liveAreas(tables)) {
        if (area.id === item.area_id) continue;
        out.push({
          id: `area:${area.id}`,
          label: areaLabel(tables, area),
          dot: colorHex(area.color),
          group: 'Areas',
          run: () => app.finish('area.move', props.target, { area_id: area.id }),
        });
      }
    }
    if (props.under && checkAction(tables, 'move.under', props.target).ok) {
      for (const dest of moveUnderTargets(tables, item.id)) {
        const areaId = effectiveAreaId(tables.items, dest);
        const area = areaId === null ? null : tables.areas[areaId];
        const parent = dest.parent_id === null ? null : tables.items[dest.parent_id];
        out.push({
          id: `item:${dest.id}`,
          label: itemTitle(dest),
          icon: 'check',
          detail: [area ? areaLabel(tables, area) : 'Inbox', parent ? itemTitle(parent) : null]
            .filter(Boolean)
            .join(' › '),
          group: 'Under an item',
          run: () => app.finish('move.under', props.target, { parent_id: dest.id }),
        });
      }
    }
    return rankEntries(out, query(), 100);
  });
  return (
    <Dialog label="Move to" class="sheet picker" onClose={() => app.closeDialog()}>
      <DialogHeader title={`Move “${name()}”`} onClose={() => app.closeDialog()} />
      <Combobox
        label="Destination"
        placeholder={
          props.area && props.under
            ? 'Search areas and tasks…'
            : props.area
              ? 'Search areas…'
              : 'Search tasks…'
        }
        query={query()}
        onQuery={setQuery}
        options={options()}
        empty="No matching destination."
        mac={app.mac}
      />
    </Dialog>
  );
}

/**
 * Nest in area…: the top-level areas an area can go inside (`areaNestTargets`), plus "Top level"
 * for a sub-area.
 */
export function AreaNestPicker(props: { target: EntityRef }) {
  const app = useContext(AppContext);
  const [query, setQuery] = createSignal('');
  const name = () => refName(app.tables, props.target) ?? 'Untitled';
  const options = createMemo((): Option[] => {
    const tables = app.tables;
    const area = tables.areas[props.target.id];
    if (!area) return [];
    const out: Option[] = [];
    if (area.parent_id !== null) {
      out.push({
        id: 'top',
        label: 'Top level',
        icon: 'area',
        group: 'Nest in',
        run: () => app.finish('area.nest', props.target, { parent_id: null }),
      });
    }
    for (const parent of areaNestTargets(tables, area.id)) {
      out.push({
        id: `area:${parent.id}`,
        label: rowName(parent),
        dot: colorHex(parent.color),
        group: 'Nest in',
        run: () => app.finish('area.nest', props.target, { parent_id: parent.id }),
      });
    }
    return rankEntries(out, query(), 100);
  });
  return (
    <Dialog label="Nest in area" class="sheet picker" onClose={() => app.closeDialog()}>
      <DialogHeader title={`Nest “${name()}”`} onClose={() => app.closeDialog()} />
      <Combobox
        label="Area"
        placeholder="Search areas…"
        query={query()}
        onQuery={setQuery}
        options={options()}
        empty="No area to nest it in."
        mac={app.mac}
      />
    </Dialog>
  );
}
