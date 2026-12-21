import { makeElement } from './dom';
import type { LoadState, MarksSetting, ShownMark } from './types';

export interface PanelView {
  frame: number;
  frameNames: ReadonlyArray<string>;
  marks: ReadonlyArray<ShownMark>;
  load: LoadState;
  setting: MarksSetting;
  signedIn: boolean;
  selectedKey: string | null;
  savedKey: string | null;
  pageDrawable: boolean;
}

export interface PanelActions {
  select: (key: string) => void;
  goToFrame: (frame: number) => void;
  retry: () => void;
}

export const SHAPE_NAMES: Record<string, string> = {
  circle: 'Circle',
  arrow: 'Arrow',
  freehand: 'Freehand',
  pin: 'Comment',
};

const addBadge = (parent: Element, outside: boolean, text: string | null): void => {
  makeElement('span', `mb${outside ? ' x' : ''}`, text, parent).setAttribute('aria-hidden', 'true');
};

const addHeader = (panel: Element, count: number, signedIn: boolean): void => {
  const header = makeElement('div', 'ph', null, panel);
  makeElement('em', '', String(count), makeElement('div', 'h', 'Marks on this page', header));
  const legend = makeElement('div', 'legend', null, header);
  const owner = makeElement('span', '', null, legend);
  addBadge(owner, false, null);
  owner.append('Owner');
  if (signedIn) {
    const others = makeElement('span', '', null, legend);
    addBadge(others, true, null);
    others.append('People the link is shared with');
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

const whoOf = (mark: ShownMark): string => {
  if (mark.email === null) {
    return 'Owner';
  }
  return mark.mine ? 'You' : mark.email;
};

const addRow = (
  panel: Element,
  mark: ShownMark,
  view: PanelView,
  onSelect: (key: string) => void,
): void => {
  const row = makeElement(
    'button',
    `row${mark.key === view.selectedKey ? ' sel' : ''}`,
    null,
    panel,
  );
  row.setAttribute('type', 'button');
  addBadge(row, mark.email !== null, String(mark.badge));
  makeElement('span', 'c', mark.comment === '' ? '(no comment)' : mark.comment, row);
  const meta = makeElement('span', 'm', null, row);
  makeElement('span', mark.email !== null && !mark.mine ? 'em' : '', whoOf(mark), meta);
  makeElement('span', '', SHAPE_NAMES[mark.shape.type] ?? mark.shape.type, meta);
  if (mark.key === view.savedKey) {
    makeElement('span', 'saved', '✓ Saved', meta);
  }
  row.addEventListener('click', () => onSelect(mark.key));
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
  const addable = view.setting === 'write' && view.signedIn;
  makeElement(
    'div',
    '',
    addable
      ? "Only the marks made on this version show. You can't edit or delete a mark once it's saved."
      : 'Only the marks made on this version show.',
    footer,
  );
};

export const renderPanel = (panel: HTMLElement, view: PanelView, actions: PanelActions): void => {
  panel.replaceChildren();
  const here = view.marks.filter((mark) => mark.frame === view.frame);
  addHeader(panel, here.length, view.signedIn);
  addStatus(panel, view, here.length, actions);
  if (!view.pageDrawable && here.length > 0) {
    makeElement(
      'p',
      'note',
      "Marks aren't drawn on this kind of page. Their comments are listed here.",
      panel,
    );
  }
  for (const mark of here) {
    addRow(panel, mark, view, actions.select);
  }
  addFooter(panel, view, actions.goToFrame);
};
