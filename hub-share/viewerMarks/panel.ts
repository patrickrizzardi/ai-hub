import type { Badge } from './badgeNumbers';
import { makeElement } from './dom';
import { makeIcon } from './icons';
import { addGuestTag } from './guestTag';
import { addBadge, addEditRow, addRow, addUndoLine } from './panelRows';
import type { LoadState, MarksSetting, RowProblem, ShownMark } from './types';

export interface EditingView {
  id: string;
  frame: number;
  badge: Badge;
  toolName: string;
  element: HTMLElement;
}

export interface PanelView {
  frame: number;
  frameNames: ReadonlyArray<string>;
  marks: ReadonlyArray<ShownMark>;
  load: LoadState;
  setting: MarksSetting;
  participant: boolean;
  publicLink: boolean;
  guest: boolean;
  selectedKey: string | null;
  savedKey: string | null;
  pageDrawable: boolean;
  editable: boolean;
  turnedOff: boolean;
  editing: EditingView | null;
  undo: {
    frame: number;
    position: number;
    badge: Badge;
    seconds: number;
    note: string | null;
    over: boolean;
  } | null;
  rowProblem: RowProblem | null;
}

export interface PanelActions {
  select: (key: string) => void;
  edit: (key: string) => void;
  remove: (key: string) => void;
  undo: () => void;
  goToFrame: (frame: number) => void;
  retry: () => void;
}

const addHeader = (panel: Element, count: number, view: PanelView): void => {
  const header = makeElement('div', 'ph', null, panel);
  makeElement('em', '', String(count), makeElement('div', 'h', 'Marks on this page', header));
  const legend = makeElement('div', 'legend', null, header);
  const owner = makeElement('span', '', null, legend);
  addBadge(owner, false, null);
  owner.append('Owner');
  if (view.participant) {
    const others = makeElement('span', '', null, legend);
    addBadge(others, true, null);
    others.append(
      view.publicLink
        ? 'Everyone else who added marks, you included'
        : 'People the link is shared with, you included',
    );
  }
  if (view.participant && view.publicLink) {
    const verified = makeElement('span', 'verified-key', null, legend);
    makeIcon('shield', verified);
    verified.append(' signed-in email');
    const guests = makeElement('span', '', null, legend);
    addGuestTag(guests);
    guests.append(' typed name, not checked');
  }
};

const addStatus = (
  panel: Element,
  view: PanelView,
  hereCount: number,
  actions: PanelActions,
): void => {
  const status = makeElement('div', 'status', null, panel);
  status.setAttribute('role', 'status');
  if (view.load === 'loading') {
    status.textContent = 'Loading marks…';
  } else if (view.load === 'failed') {
    const failed = makeElement('div', 'problem', null, panel);
    failed.setAttribute('role', 'alert');
    makeElement('p', '', 'The marks could not be loaded. The page still works.', failed);
    makeElement('button', 'btn', 'Try again', failed).addEventListener('click', actions.retry);
  } else if (hereCount === 0) {
    status.textContent = view.marks.length === 0 ? 'No marks yet.' : 'No marks on this page.';
  }
};

const footText = (view: PanelView): string => {
  if (!view.editable) {
    return 'Only the marks made on this version show.';
  }
  return view.guest
    ? 'Only the marks made on this version show. You can edit or delete marks made in this browser. Everyone with the link sees the change at once.'
    : 'Only the marks made on this version show. You can edit or delete your own marks. Everyone with the link sees the change at once.';
};

const addFooter = (panel: Element, view: PanelView, goToFrame: (frame: number) => void): void => {
  const footer = makeElement('div', 'panel-foot', null, panel);
  const elsewhere = new Map<number, number>();
  for (const mark of view.marks) {
    if (mark.frame !== view.frame) {
      elsewhere.set(mark.frame, (elsewhere.get(mark.frame) ?? 0) + 1);
    }
  }
  for (const [frame, count] of elsewhere) {
    const line = makeElement('div', '', `${count} more on `, footer);
    const link = makeElement('button', 'link', view.frameNames[frame - 1] ?? `page ${frame}`, line);
    link.setAttribute('type', 'button');
    link.addEventListener('click', () => goToFrame(frame));
  }
  makeElement('div', '', footText(view), footer);
  if (view.turnedOff && view.participant) {
    makeElement(
      'div',
      '',
      'The owner turned off adding marks, so marks can’t be changed now. You can still read them.',
      footer,
    );
  }
};

export const renderPanel = (panel: HTMLElement, view: PanelView, actions: PanelActions): void => {
  panel.replaceChildren();
  const here = view.marks.filter((mark) => mark.frame === view.frame);
  addHeader(panel, here.length, view);
  addStatus(panel, view, here.length, actions);
  if (!view.pageDrawable && here.length > 0) {
    makeElement(
      'p',
      'note',
      "Marks aren't drawn on this kind of page. Their comments are listed here.",
      panel,
    );
  }
  here.forEach((mark, position) => {
    if (view.undo?.frame === view.frame && view.undo.position === position) {
      addUndoLine(panel, view.undo, actions);
    }
    if (view.editing !== null && mark.id === view.editing.id) {
      addEditRow(panel, view.editing);
    } else {
      addRow(panel, mark, view, actions);
    }
  });
  if (view.editing?.frame === view.frame && !here.some((mark) => mark.id === view.editing?.id)) {
    addEditRow(panel, view.editing);
  }
  if (view.undo?.frame === view.frame && view.undo.position >= here.length) {
    addUndoLine(panel, view.undo, actions);
  }
  addFooter(panel, view, actions.goToFrame);
};
