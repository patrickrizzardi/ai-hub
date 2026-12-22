import { badgeText, badgeWord } from './badgeNumbers';
import { makeElement } from './dom';
import { editedLabel } from './editLogic';
import { makeIcon } from './icons';
import { addGuestTag } from './guestTag';
import { isOutside } from './markIdentity';
import { buildNotice } from './notice';
import type { EditingView, PanelActions, PanelView } from './panel';
import { SHAPE_NAMES } from './shapeNames';
import type { ShownMark } from './types';

export const addBadge = (parent: Element, outside: boolean, text: string | null): void => {
  makeElement('span', `mb${outside ? ' x' : ''}`, text, parent).setAttribute('aria-hidden', 'true');
};

const labelOf = (mark: ShownMark): string => {
  if (mark.mine) {
    return 'You';
  }
  return mark.author === 'guest' ? (mark.authorName ?? '') : (mark.email ?? mark.authorName ?? '');
};

const addWho = (meta: Element, mark: ShownMark): void => {
  if (mark.author === 'owner') {
    makeElement('span', '', 'Owner', meta);
    return;
  }
  const who = makeElement('span', mark.mine ? 'who-name' : 'em who-name', null, meta);
  if (mark.author === 'verified' && !mark.mine) {
    makeIcon('shield', makeElement('span', 'verified-mark', null, who));
  }
  who.append(labelOf(mark));
  if (mark.author === 'guest') {
    addGuestTag(meta);
  } else if (mark.mine) {
    makeIcon('shield', makeElement('span', 'verified-mark', null, meta));
  }
};

const addActions = (row: Element, mark: ShownMark, actions: PanelActions): void => {
  const acts = makeElement('div', 'acts', null, row);
  const edit = makeElement('button', 'btn', null, acts) as HTMLButtonElement;
  edit.type = 'button';
  edit.setAttribute('aria-label', `Edit mark ${badgeWord(mark.badge)}`);
  makeIcon('pencil', edit);
  edit.append(' Edit');
  edit.addEventListener('click', () => actions.edit(mark.key));
  const remove = makeElement('button', 'btn del', null, acts) as HTMLButtonElement;
  remove.type = 'button';
  remove.setAttribute('aria-label', `Delete mark ${badgeWord(mark.badge)}`);
  makeIcon('trash', remove);
  remove.append(' Delete');
  remove.addEventListener('click', () => actions.remove(mark.key));
};

const addMeta = (row: Element, mark: ShownMark, view: PanelView): void => {
  const meta = makeElement('div', 'm', null, row);
  addWho(meta, mark);
  makeElement('span', '', SHAPE_NAMES[mark.shape.type] ?? mark.shape.type, meta);
  const edited = editedLabel(mark.editedAt, mark.editedByOwner);
  if (edited !== null) {
    makeElement('span', 'edited', edited, meta);
  }
  if (mark.key === view.savedKey) {
    const saved = makeElement('span', 'saved', null, meta);
    makeIcon('check', saved);
    saved.append(' Saved');
  }
};

export const addRow = (
  panel: Element,
  mark: ShownMark,
  view: PanelView,
  actions: PanelActions,
): void => {
  const selected = mark.key === view.selectedKey;
  const row = makeElement(
    'div',
    `row${selected ? ' sel' : ''}${isOutside(mark) ? ' x' : ''}`,
    null,
    panel,
  );
  row.dataset['id'] = mark.id ?? '';
  addBadge(row, isOutside(mark), badgeText(mark.badge));
  const pick = makeElement(
    'button',
    'c pick',
    mark.comment === '' ? '(no comment)' : mark.comment,
    row,
  ) as HTMLButtonElement;
  pick.type = 'button';
  addMeta(row, mark, view);
  if (selected && view.editable && mark.mine && mark.id !== null) {
    addActions(row, mark, actions);
  }
  if (mark.id !== null && view.rowProblem?.id === mark.id) {
    buildNotice(view.rowProblem.spec, row).classList.add('wide');
  }
  row.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || event.target.closest('.acts, .notice') === null) {
      actions.select(mark.key);
    }
  });
};

export const addEditRow = (panel: Element, editing: EditingView): void => {
  const row = makeElement('div', 'row sel x editing', null, panel);
  row.dataset['id'] = editing.id;
  addBadge(row, true, badgeText(editing.badge));
  makeElement('span', 'c lbl', `Editing your ${editing.toolName.toLowerCase()}`, row);
  row.append(editing.element);
};

export const addUndoLine = (
  panel: Element,
  undo: NonNullable<PanelView['undo']>,
  actions: PanelActions,
): void => {
  const line = makeElement('div', 'undo', null, panel);
  line.setAttribute('role', 'status');
  makeIcon('trash', line);
  makeElement('span', '', undo.note ?? `Mark ${badgeWord(undo.badge)} deleted.`, line);
  if (!undo.over) {
    const button = makeElement('button', 'btn sm', null, line) as HTMLButtonElement;
    button.type = 'button';
    makeIcon('undo', button);
    button.append(' Undo');
    button.addEventListener('click', actions.undo);
    makeElement('span', 't mono', `${undo.seconds} s`, line);
  }
};
