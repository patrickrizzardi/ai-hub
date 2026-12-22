import { badgeWord } from './badgeNumbers';
import type { Badge } from './badgeNumbers';
import { watchSaveKeys } from './comment';
import { makeElement } from './dom';
import { makeIcon } from './icons';
import type { IconName } from './icons';
import { buildNotice } from './notice';
import type { NoticeSpec } from './noticeSpec';

type ShapeLine = 'unchanged' | 'drawing' | 'drawn' | 'gone';

export interface EditBoxConfig {
  badge: Badge;
  toolName: string;
  tool: IconName;
  text: string;
  onSave: (typed: string) => void;
  onCancel: () => void;
  onRedraw: () => void;
}

export interface EditBox {
  element: HTMLElement;
  typed: () => string;
  setBusy: (busy: boolean) => void;
  setShapeLine: (line: ShapeLine, redrawable: boolean) => void;
  setNotice: (spec: NoticeSpec | null) => void;
  focus: () => void;
  hasFocus: () => boolean;
}

const SPINNER_AFTER_MS = 1000;
const COMMENT_MAX = 5000;

const shapeWords = (line: ShapeLine, toolName: string): string => {
  const tool = toolName.toLowerCase();
  return {
    unchanged: `${toolName} on the page, unchanged.`,
    drawing: `Redrawing: draw a new ${tool} on the page. Esc keeps the old one.`,
    drawn: `New ${tool} drawn. The grey one goes when you save.`,
    gone: 'This mark is gone from the page.',
  }[line];
};

export const buildEditBox = (config: EditBoxConfig): EditBox => {
  const element = makeElement('div', 'edit', null, null);
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', `Edit mark ${badgeWord(config.badge)}`);
  const field = makeElement('textarea', '', null, element) as HTMLTextAreaElement;
  field.setAttribute('aria-label', `Comment for mark ${badgeWord(config.badge)}`);
  field.maxLength = COMMENT_MAX;
  field.value = config.text;

  const shape = makeElement('div', 'shape', null, element);
  makeIcon(config.tool, shape);
  const shapeText = makeElement('span', '', null, shape);
  const redraw = makeElement('button', 'lnk', null, shape) as HTMLButtonElement;
  redraw.type = 'button';
  redraw.addEventListener('click', config.onRedraw);

  const noticeSlot = makeElement('div', 'slot', null, element);
  const foot = makeElement('div', 'ft', null, element);
  makeElement('span', 'k', 'Ctrl+Enter saves · Esc cancels', foot);
  const cancel = makeElement('button', 'btn ghost', 'Cancel', foot) as HTMLButtonElement;
  const save = makeElement('button', 'btn primary', 'Save changes', foot) as HTMLButtonElement;
  cancel.type = 'button';
  save.type = 'button';

  let busy = false;
  let spinnerTimer = 0;
  const trySave = (): void => {
    if (!busy) {
      config.onSave(field.value);
    }
  };
  cancel.addEventListener('click', config.onCancel);
  save.addEventListener('click', trySave);
  watchSaveKeys(field, trySave, config.onCancel);

  const showSaving = (): void => {
    save.replaceChildren();
    makeElement('span', 'spin', null, save);
    save.append(' Saving…');
  };
  return {
    element,
    typed: () => field.value,
    setBusy: (next) => {
      busy = next;
      window.clearTimeout(spinnerTimer);
      save.setAttribute('aria-disabled', String(next));
      field.readOnly = next;
      if (next) {
        save.textContent = 'Saving…';
        spinnerTimer = window.setTimeout(showSaving, SPINNER_AFTER_MS);
      } else {
        save.textContent = 'Save changes';
      }
    },
    setShapeLine: (line, redrawable) => {
      shapeText.textContent = shapeWords(line, config.toolName);
      redraw.hidden = !redrawable || line === 'drawing' || line === 'gone';
      redraw.textContent = line === 'drawn' ? 'Draw again' : 'Redraw it';
    },
    setNotice: (spec) => {
      noticeSlot.replaceChildren();
      if (spec !== null) {
        buildNotice(spec, noticeSlot);
      }
    },
    focus: () => field.focus(),
    hasFocus: () => element.contains(document.activeElement),
  };
};
