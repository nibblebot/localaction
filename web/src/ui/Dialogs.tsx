// The one open dialog, by its state (app.dialog).
import { Match, Switch, useContext } from 'solid-js';
import ActionMenu from './ActionMenu.tsx';
import { AppContext, type DialogState } from './app.ts';
import AvatarDialog from './AvatarDialog.tsx';
import Dialog from './Dialog.tsx';
import { CreateDialog, NoteDialog, QuickAdd } from './Forms.tsx';
import GuideSheet from './GuideSheet.tsx';
import Nav from './Nav.tsx';
import Palette from './Palette.tsx';
import { HelpSheet, SyncDialog } from './Panels.tsx';
import {
  AreaNestPicker,
  ColorPicker,
  DatePicker,
  IconPicker,
  MovePicker,
  PersonPicker,
} from './Pickers.tsx';
import ViewEditor from './ViewEditor.tsx';

export default function Dialogs() {
  const app = useContext(AppContext);
  const of = <T extends DialogState['type']>(type: T) => {
    const d = app.dialog();
    return d?.type === type ? (d as Extract<DialogState, { type: T }>) : null;
  };
  return (
    <Switch>
      <Match when={of('drawer')}>
        <Dialog label="Navigation" class="drawer" onClose={() => app.closeDialog()}>
          <Nav inDrawer />
        </Dialog>
      </Match>
      <Match when={of('palette')}>{(d) => <Palette target={d().target} />}</Match>
      <Match when={of('help')}>
        <HelpSheet />
      </Match>
      <Match when={of('sync')}>
        <SyncDialog />
      </Match>
      <Match when={of('quick-add')}>
        <QuickAdd />
      </Match>
      <Match when={of('new-area')}>
        {(d) => <CreateDialog kind="area" parentId={d().parentId} />}
      </Match>
      <Match when={of('new-person')}>
        <CreateDialog kind="person" />
      </Match>
      <Match when={of('menu')}>{(d) => <ActionMenu target={d().ref} anchor={d().anchor} />}</Match>
      <Match when={of('date')}>{(d) => <DatePicker target={d().ref} />}</Match>
      <Match when={of('person')}>{(d) => <PersonPicker target={d().ref} />}</Match>
      <Match when={of('color')}>{(d) => <ColorPicker target={d().ref} />}</Match>
      <Match when={of('icon')}>{(d) => <IconPicker target={d().ref} />}</Match>
      <Match when={of('avatar')}>{(d) => <AvatarDialog target={d().ref} />}</Match>
      <Match when={of('move')}>
        {(d) => <MovePicker target={d().ref} area={d().area} under={d().under} />}
      </Match>
      <Match when={of('nest')}>{(d) => <AreaNestPicker target={d().ref} />}</Match>
      <Match when={of('note')}>{(d) => <NoteDialog target={d().ref} />}</Match>
      <Match when={of('view-editor')}>
        {(d) => <ViewEditor viewId={d().viewId} form={d().form} />}
      </Match>
      <Match when={of('guide')}>
        <GuideSheet />
      </Match>
    </Switch>
  );
}
