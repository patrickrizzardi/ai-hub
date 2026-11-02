import type { TaskTrigger } from '@shared/validation/Board';

import { localIso } from './time';

export type TriggerFormKind = 'text' | 'card' | 'date' | 'file';

/** What the Park form holds for the trigger, as its fields hold it. */
export interface TriggerForm {
  readonly kind: TriggerFormKind;
  readonly text: string;
  readonly cardId: string;
  /** A datetime-local value, in the owner's time zone. */
  readonly at: string;
  readonly path: string;
}

export type TriggerBuild =
  | { readonly trigger: TaskTrigger; readonly problem: null }
  | { readonly trigger: null; readonly problem: string };

const refuse = (problem: string): TriggerBuild => ({ trigger: null, problem });

/**
 * The trigger the form describes, or what is missing from it. `openCards` is how many other cards
 * a cardDone trigger could wait for; `now` is the moment a date must come after.
 */
export const buildTrigger = (
  form: TriggerForm,
  openCards: number,
  now: number = Date.now(),
): TriggerBuild => {
  if (form.kind === 'card') {
    if (form.cardId !== '') {
      return { trigger: { kind: 'cardDone', taskId: Number(form.cardId) }, problem: null };
    }
    return refuse(
      openCards === 0
        ? 'There is no other open card to wait for. Use a written trigger instead.'
        : 'Pick the card whose Done brings it back.',
    );
  }
  if (form.kind === 'date') {
    const at = form.at === '' ? null : localIso(form.at);
    if (at === null) {
      return refuse('Pick a date and time.');
    }
    if (Date.parse(at) <= now) {
      return refuse('That moment has already passed. Pick a later one.');
    }
    return { trigger: { kind: 'date', at }, problem: null };
  }
  if (form.kind === 'file') {
    const path = form.path.trim();
    return path === ''
      ? refuse('Name a file, folder or glob to watch.')
      : { trigger: { kind: 'fileChange', path }, problem: null };
  }
  const text = form.text.trim();
  return text === ''
    ? refuse('Say what should bring it back. The card needs a trigger to be parked.')
    : { trigger: { kind: 'text', text }, problem: null };
};
