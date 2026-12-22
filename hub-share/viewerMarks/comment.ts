import { badgeText, badgeWord } from './badgeNumbers';
import type { Badge } from './badgeNumbers';
import { makeElement } from './dom';
import { cleanName } from './guestStorage';
import { makeIcon } from './icons';
import {
  buildNameField,
  buildNotKeptNotice,
  describeFirstName,
  describeNewName,
} from './nameField';
import type { NameField } from './nameField';
import { addGuestTag } from './guestTag';

export interface CommentBox {
  element: HTMLElement;
  setBusy: (busy: boolean) => void;
  setProblem: (problem: string | null, signInAgain: boolean) => void;
  focus: () => void;
}

export type CommentIdentity =
  | { kind: 'guest'; name: string | null; keepsAcrossPages: boolean }
  | { kind: 'verified'; email: string };

export interface CommentConfig {
  badge: Badge;
  shapeName: string;
  version: number;
  identity: CommentIdentity | null;
  onSave: (comment: string, guestName: string | null) => void;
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

type NameChoice = { ok: true; name: string | null } | { ok: false };

interface WhoPart {
  nameToSave: () => NameChoice;
  nameShown: () => boolean;
  focusName: () => void;
  setBusy: (busy: boolean) => void;
  watchKeys: (onSave: () => void, onCancel: () => void) => void;
}

const buildSignedInLine = (parent: Element, email: string): void => {
  const line = makeElement('div', 'identity-line', null, parent);
  makeIcon('shield', line);
  line.append('As ');
  makeElement('b', '', email, line);
  line.append(', verified');
};

const buildGuestPart = (
  parent: Element,
  identity: Extract<CommentIdentity, { kind: 'guest' }>,
): WhoPart => {
  const slot = makeElement('div', 'who-slot', null, parent);
  let field: NameField | null = null;
  const showField = (value: string): void => {
    slot.replaceChildren();
    field = buildNameField({
      idSuffix: 'mark',
      value,
      describe: identity.name === null ? describeFirstName : describeNewName(identity.name),
    });
    slot.append(field.element);
  };
  if (identity.name === null) {
    showField('');
  } else {
    const line = makeElement('div', 'identity-line', null, slot);
    makeIcon('user', line);
    line.append('As ');
    makeElement('b', '', identity.name, line);
    addGuestTag(line);
    const change = makeElement('button', 'lnk', 'Change name', line) as HTMLButtonElement;
    change.type = 'button';
    change.addEventListener('click', () => {
      showField(identity.name ?? '');
      field?.input.focus();
    });
  }
  return {
    nameShown: () => field !== null,
    focusName: () => field?.input.focus(),
    nameToSave: () => {
      if (field === null) {
        return identity.name === null ? { ok: false } : { ok: true, name: identity.name };
      }
      const typed = cleanName(field.input.value);
      field.showProblem(typed === '');
      return typed === '' ? { ok: false } : { ok: true, name: typed };
    },
    setBusy: (busy) => {
      if (field !== null) {
        field.input.readOnly = busy;
      }
    },
    watchKeys: (onSave, onCancel) => {
      slot.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          onSave();
        }
      });
    },
  };
};

const buildWho = (parent: Element, identity: CommentIdentity | null): WhoPart => {
  if (identity?.kind === 'guest') {
    return buildGuestPart(parent, identity);
  }
  if (identity?.kind === 'verified') {
    buildSignedInLine(parent, identity.email);
  }
  return {
    nameShown: () => false,
    focusName: () => undefined,
    nameToSave: () => ({ ok: true, name: null }),
    setBusy: () => undefined,
    watchKeys: () => undefined,
  };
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

  const who = buildWho(element, config.identity);
  const field = makeElement('textarea', '', null, element) as HTMLTextAreaElement;
  field.id = 'comment-text';
  field.setAttribute('aria-label', `Comment for mark ${badgeWord(config.badge)}`);
  if (config.identity !== null) {
    const label = makeElement('label', 'cl', 'Comment', null) as HTMLLabelElement;
    label.htmlFor = field.id;
    field.before(label);
  }
  field.maxLength = commentMax;
  const problem = buildProblemLine(element);
  if (config.identity?.kind === 'guest' && !config.identity.keepsAcrossPages) {
    buildNotKeptNotice(element);
  }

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
      return;
    }
    const choice = who.nameToSave();
    if (!choice.ok) {
      who.focusName();
      return;
    }
    config.onSave(comment, choice.name);
  };
  discard.addEventListener('click', config.onDiscard);
  save.addEventListener('click', trySave);
  watchSaveKeys(field, trySave, config.onDiscard);
  who.watchKeys(trySave, config.onDiscard);
  return {
    element,
    setBusy: (next) => {
      busy = next;
      save.textContent = next ? 'Saving…' : 'Save mark';
      save.setAttribute('aria-disabled', String(next));
      field.readOnly = next;
      who.setBusy(next);
    },
    setProblem: (text, signInAgain) => {
      problem.line.hidden = text === null;
      problem.text.textContent = text === null ? '' : `${text} `;
      problem.signIn.hidden = !signInAgain;
    },
    focus: () => (who.nameShown() ? who.focusName() : field.focus()),
  };
};
