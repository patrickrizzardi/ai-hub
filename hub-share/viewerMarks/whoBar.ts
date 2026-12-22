import { makeElement } from './dom';
import { cleanName } from './guestStorage';
import { addGuestTag } from './guestTag';
import { makeIcon } from './icons';
import { buildNameField, describeNewName } from './nameField';
import { canAdd } from './layerView';
import type { LayerContext } from './types';

const NAME_EDITOR_CLASS = 'namepop';

const closeNameEditor = (context: LayerContext): void => {
  context.elements.who.parentElement?.querySelector(`.${NAME_EDITOR_CLASS}`)?.remove();
};

const openNameEditor = (context: LayerContext, opener: HTMLElement): void => {
  const bar = context.elements.who.parentElement;
  if (bar === null || bar.querySelector(`.${NAME_EDITOR_CLASS}`) !== null) {
    return;
  }
  const current = context.guest.name() ?? '';
  const box = makeElement('div', `pop ${NAME_EDITOR_CLASS}`, null, bar);
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Change your name');
  const field = buildNameField({
    idSuffix: 'bar',
    value: current,
    describe: describeNewName(current),
  });
  box.append(field.element);
  const foot = makeElement('div', 'ft', null, box);
  const cancel = makeElement('button', 'btn ghost sm', 'Cancel', foot) as HTMLButtonElement;
  const save = makeElement('button', 'btn primary sm', 'Save name', foot) as HTMLButtonElement;
  cancel.type = 'button';
  save.type = 'button';
  const leave = (): void => {
    closeNameEditor(context);
    opener.focus();
  };
  const submit = (): void => {
    const typed = cleanName(field.input.value);
    field.showProblem(typed === '');
    if (typed === '') {
      field.input.focus();
      return;
    }
    context.guest.rememberName(typed);
    closeNameEditor(context);
    context.actions.render();
  };
  cancel.addEventListener('click', leave);
  save.addEventListener('click', submit);
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      leave();
    } else if (event.key === 'Enter' && event.target === field.input) {
      event.preventDefault();
      submit();
    }
  });
  field.input.focus();
};

const renderGuestWho = (context: LayerContext, who: HTMLElement): void => {
  who.replaceChildren();
  makeIcon('user', who);
  const name = context.guest.name();
  if (name === null) {
    makeElement('span', '', 'Not signed in · you’ll give a name with your first mark', who);
    return;
  }
  const marking = makeElement('span', '', 'Marking as ', who);
  makeElement('b', '', name, marking);
  addGuestTag(who);
  const change = makeElement('button', 'lnk', 'Change name', who) as HTMLButtonElement;
  change.type = 'button';
  change.addEventListener('click', () => openNameEditor(context, change));
};

export const renderWho = (context: LayerContext): void => {
  const { who } = context.elements;
  if (!canAdd(context)) {
    closeNameEditor(context);
    who.replaceChildren(...context.viewOnlyNodes.map((node) => node.cloneNode(true)));
    who.classList.remove('signed');
    return;
  }
  if (context.identity === 'guest') {
    renderGuestWho(context, who);
  } else {
    who.replaceChildren();
    makeIcon('shield', who);
    who.append(' Signed in as ');
    makeElement('b', '', context.myEmail, who);
  }
  who.classList.add('signed');
};
