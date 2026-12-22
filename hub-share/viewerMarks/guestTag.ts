import { makeElement } from './dom';
import { makeIcon } from './icons';

export const addGuestTag = (parent: Element): void => {
  const tag = makeElement('span', 'gtag', null, parent);
  tag.title = 'A typed name, not checked';
  makeIcon('guest', tag);
  tag.append('guest');
};
