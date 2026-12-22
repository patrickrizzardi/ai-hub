import { badgeText, badgeWord } from './badgeNumbers';
import type { Badge } from './badgeNumbers';
import { makeElement } from './dom';

export interface CommentBox {
  element: HTMLElement;
  setBusy: (busy: boolean) => void;
  setProblem: (problem: string | null, signInAgain: boolean) => void;
  focus: () => void;
}

export interface CommentConfig {
  badge: Badge;
  shapeName: string;
  version: number;
  onSave: (comment: string) => void;
  onDiscard: () => void;
}

const buildProblemLine = (
  parent: Element,
): { line: HTMLElement; text: HTMLElement; signIn: HTMLAnchorElement } => {
  const line = makeElement('p', 'problem', null, parent);
  line.setAttribute('role', 'alert');
  line.hidden = true;
  const text = makeElement('span', '', null, line);
  const signIn = makeElement('a', 'link', 'Sign in again', line) as HTMLAnchorElement;
  signIn.href = location.href;
  signIn.target = '_blank';
  signIn.rel = 'noopener';
  signIn.hidden = true;
  return { line, text, signIn };
};

export const watchSaveKeys = (
  field: HTMLTextAreaElement,
  onSave: () => void,
  onCancel: () => void,
): void => {
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSave();
    }
  });
};

export const buildCommentBox = (config: CommentConfig): CommentBox => {
  const commentMax = 5000;
  const element = makeElement('div', 'pop', null, null);
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', `Comment on mark ${badgeWord(config.badge)}`);
  const head = makeElement('div', 'hd', null, element);
  makeElement('span', 'mb x', badgeText(config.badge), head).setAttribute('aria-hidden', 'true');
  head.append(`New ${config.shapeName.toLowerCase()}`);
  makeElement('span', 'ver', `on v${config.version}`, head);

  const field = makeElement('textarea', '', null, element) as HTMLTextAreaElement;
  field.setAttribute('aria-label', `Comment for mark ${badgeWord(config.badge)}`);
  field.maxLength = commentMax;
  const problem = buildProblemLine(element);

  const foot = makeElement('div', 'ft', null, element);
  makeElement('span', 'k', 'Ctrl+Enter saves', foot);
  const discard = makeElement('button', 'btn ghost', 'Discard', foot) as HTMLButtonElement;
  const save = makeElement('button', 'btn primary', 'Save mark', foot) as HTMLButtonElement;
  discard.type = 'button';
  save.type = 'button';

  let busy = false;
  const trySave = (): void => {
    const comment = field.value.trim();
    if (busy) {
      return;
    }
    if (comment === '') {
      config.onDiscard();
    } else {
      config.onSave(comment);
    }
  };
  discard.addEventListener('click', config.onDiscard);
  save.addEventListener('click', trySave);
  watchSaveKeys(field, trySave, config.onDiscard);
  return {
    element,
    setBusy: (next) => {
      busy = next;
      save.textContent = next ? 'Saving…' : 'Save mark';
      save.setAttribute('aria-disabled', String(next));
      field.readOnly = next;
    },
    setProblem: (text, signInAgain) => {
      problem.line.hidden = text === null;
      problem.text.textContent = text === null ? '' : `${text} `;
      problem.signIn.hidden = !signInAgain;
    },
    focus: () => field.focus(),
  };
};
