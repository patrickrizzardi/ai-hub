import { makeElement } from './dom';
import { makeIcon } from './icons';
import { GUEST_NAME_MAX } from './guestStorage';

export const NAME_PROBLEM =
  "Type a name so the owner knows who left this mark. Any name works; it isn't checked.";

export interface NameField {
  element: HTMLElement;
  input: HTMLInputElement;
  showProblem: (shown: boolean) => void;
}

export interface NameFieldConfig {
  idSuffix: string;
  value: string;
  describe: (help: HTMLElement, typed: string) => void;
}

export const buildNameField = (config: NameFieldConfig): NameField => {
  const element = makeElement('div', 'fld', null, null);
  const inputId = `guest-name-${config.idSuffix}`;
  const label = makeElement('label', '', 'Your name', element) as HTMLLabelElement;
  label.htmlFor = inputId;
  const input = makeElement('input', 'in', null, element) as HTMLInputElement;
  input.id = inputId;
  input.maxLength = GUEST_NAME_MAX;
  input.autocomplete = 'name';
  input.value = config.value;
  const problem = makeElement('span', 'err', null, element);
  problem.id = `${inputId}-problem`;
  makeIcon('warn', problem);
  makeElement('span', '', NAME_PROBLEM, problem);
  problem.hidden = true;
  const help = makeElement('span', 'help', null, element);
  const describeTyped = (): void => config.describe(help, input.value.trim());
  describeTyped();
  input.addEventListener('input', describeTyped);
  return {
    element,
    input,
    showProblem: (shown) => {
      problem.hidden = !shown;
      input.classList.toggle('bad', shown);
      if (shown) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', problem.id);
      } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    },
  };
};

export const describeFirstName = (help: HTMLElement, typed: string): void => {
  help.replaceChildren('Shown with your marks as ');
  makeElement('b', '', `${typed === '' ? 'your name' : typed} · guest`, help);
  help.append('. This browser keeps it, so other shared pages won’t ask again.');
};

export const describeNewName =
  (previous: string): NameFieldConfig['describe'] =>
  (help, typed) => {
    help.replaceChildren('New marks show ');
    makeElement('b', '', `${typed === '' ? 'your name' : typed} · guest`, help);
    help.append('. Marks you already left keep ');
    makeElement('b', '', previous, help);
    help.append('.');
  };

export const buildNotKeptNotice = (parent: Element): HTMLElement => {
  const notice = makeElement('div', 'notice info', null, parent);
  makeIcon('info', notice);
  makeElement(
    'span',
    '',
    'This browser won’t keep your name, so other shared pages will ask again. You can still edit and delete your marks while this page is open.',
    notice,
  );
  return notice;
};
