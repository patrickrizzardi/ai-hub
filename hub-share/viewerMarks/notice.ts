import { makeElement } from './dom';
import { makeIcon } from './icons';

export type NoticeAction =
  | { label: string; copyText: string }
  | { label: string; run: () => void }
  | { label: string; href: string };

export interface NoticeSpec {
  tone: 'crit' | 'warn';
  icon: 'warn' | 'x';
  lead: string;
  text: string;
  action: NoticeAction | null;
}

const buildAction = (action: NoticeAction, parent: Element): void => {
  if ('href' in action) {
    const link = makeElement('a', 'btn sm', action.label, parent) as HTMLAnchorElement;
    link.href = action.href;
    link.target = '_blank';
    link.rel = 'noopener';
    return;
  }
  const button = makeElement('button', 'btn sm', null, parent) as HTMLButtonElement;
  button.type = 'button';
  if ('copyText' in action) {
    makeIcon('copy', button);
    button.append(` ${action.label}`);
    button.addEventListener('click', () => {
      navigator.clipboard
        .writeText(action.copyText)
        .then(() => {
          button.textContent = 'Copied';
        })
        .catch(() => {
          button.textContent = 'Copy failed: select the text and copy it';
        });
    });
  } else {
    button.textContent = action.label;
    button.addEventListener('click', action.run);
  }
};

export const buildNotice = (spec: NoticeSpec, parent: Element | null): HTMLElement => {
  const notice = makeElement('div', `notice ${spec.tone}`, null, parent);
  notice.setAttribute('role', 'alert');
  makeIcon(spec.icon, notice);
  const words = makeElement('span', '', null, notice);
  makeElement('span', 'lead', spec.lead, words);
  words.append(` ${spec.text}`);
  if (spec.action !== null) {
    buildAction(spec.action, notice);
  }
  return notice;
};
