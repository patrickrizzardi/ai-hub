import type { BoardPlanView, DependencyGate, TaskView } from '@shared/validation/Board';

import { conflictOf, describeFailure } from '@/lib/failure';

import type { CardIndex } from './model';
import { statusLabels } from '@/lib/cards';
import { cardNumber, openDependencies } from './model';

/** The field of the panel that is open for editing. */
export type EditKey = 'title' | 'agent' | 'project' | 'plan' | 'deps' | 'exit' | 'links';

/** An open editor, with the version of the card it was opened on: the version its save carries. */
export interface Edit {
  readonly key: EditKey;
  readonly base: number;
}

/**
 * The control a write came from. A refusal is shown beside it: the notes editor, an open property
 * editor, the status control (`move`), the Blocked or Parked question, or the approval block.
 */
export type FailureScope = EditKey | 'notes' | 'move' | 'blocked' | 'park' | 'answer';

/** The controls that move a card between columns: a refusal there is about where the card is now. */
export const isMoveScope = (scope: FailureScope): boolean =>
  scope === 'move' || scope === 'blocked' || scope === 'park' || scope === 'answer';

/** What the hub refused, in the shapes the panel answers differently. */
export type PanelError =
  | { readonly kind: 'start'; readonly message: string }
  | { readonly kind: 'loop'; readonly message: string }
  | { readonly kind: 'stale'; readonly message: string }
  | {
      readonly kind: 'failed';
      readonly message: string;
      /** The write may have been applied anyway (no answer came back): the board is re-read. */
      readonly unconfirmed: boolean;
    };

/** A refusal and the control it belongs to. */
export interface PanelFailure {
  readonly scope: FailureScope;
  readonly error: PanelError;
}

/**
 * Sorts a failed write into what the panel shows. A 409 whose fresh card is newer than the one the
 * write was made from is a stale edit; one at the same version is a refusal, and the message says
 * which: a start held back by a dependency, or a dependency list that would close a loop.
 *
 * The kind of a same-version refusal is read off the start of the hub's message, because the 409
 * body is `{ error, current }` and carries no structured reason. The strings are the hub's, in
 * server/modules/board/moves.ts ("Waiting on …") and tasks.ts ("… wait on itself"), and a test pins
 * them; when the body gains a reason field, read it here instead.
 */
export const classifyFailure = (error: unknown, sent: TaskView): PanelError => {
  const conflict = conflictOf(error);
  if (conflict !== null) {
    const newer = 'version' in conflict.current && conflict.current.version > sent.version;
    if (newer) {
      return { kind: 'stale', message: conflict.error };
    }
    if (conflict.error.startsWith('Waiting on')) {
      return { kind: 'start', message: conflict.error };
    }
    if (conflict.error.includes('wait on itself')) {
      return { kind: 'loop', message: conflict.error };
    }
    return { kind: 'failed', message: conflict.error, unconfirmed: false };
  }
  const failure = describeFailure(error);
  return { kind: 'failed', message: failure.message, unconfirmed: failure.unconfirmed };
};

/**
 * What the card holds now for a field, in words, so a stale save can show it beside the draft that
 * would replace it. One function for every property editor and the title.
 */
export const currentValue = (
  key: EditKey,
  task: TaskView,
  plans: ReadonlyArray<BoardPlanView>,
  projectName: string | null,
): string => {
  switch (key) {
    case 'title':
      return task.title;
    case 'agent':
      return task.assignedAgent?.name ?? 'Unassigned';
    case 'project':
      return projectName ?? 'No project';
    case 'plan':
      return plans.find((plan) => plan.id === task.planId)?.title ?? 'No plan';
    case 'deps':
      return task.dependsOn.length === 0
        ? 'Waits on nothing'
        : task.dependsOn.map(cardNumber).join(', ');
    case 'exit':
      return task.exitTest ?? 'Empty';
    case 'links':
      return task.links.length === 0 ? 'No links' : task.links.join(', ');
    default:
      return '';
  }
};

/** The status a dependency must reach, as the board words it. */
export const gateLabel = (gate: DependencyGate): string => statusLabels[gate];

export interface PanelNotice {
  readonly tone: 'crit' | 'warn';
  /** The bold first sentence; empty when the message stands alone. */
  readonly title: string;
  /** What follows it. */
  readonly body: string;
  /** The refusal is a start held back by dependencies, which the panel offers to edit. */
  readonly editsDependencies: boolean;
}

/**
 * The words a refusal is shown in, beside the control that sent it. A refused move says it did not
 * happen and where the card is now, from the live card; a refused edit says what is still in the
 * open control. A refused start names the cards still short of the hub's dependency gate.
 */
export const noticeFor = (
  failure: PanelFailure,
  task: TaskView,
  cards: CardIndex,
  gate: DependencyGate,
): PanelNotice => {
  const { error, scope } = failure;
  const where = `${cardNumber(task.id)} is ${statusLabels[task.status]}`;
  const moved = isMoveScope(scope);
  if (error.kind === 'start') {
    const open = openDependencies(task, cards, gate);
    const waitsOn =
      open.length > 0
        ? `It waits on ${open.map((card) => `${cardNumber(card.id)} (${statusLabels[card.status]})`).join(', ')}. `
        : `${error.message}. `;
    return {
      tone: 'crit',
      title: `${cardNumber(task.id)} can't go to In progress yet.`,
      body: `${waitsOn}A card moves into In progress, from any column, once every card it waits on reaches ${gateLabel(gate)}. The move did not happen: ${where}.`,
      editsDependencies: true,
    };
  }
  if (error.kind === 'loop') {
    return {
      tone: 'crit',
      title: 'That would make a loop.',
      body: `${error.message} Nothing was saved.`,
      editsDependencies: false,
    };
  }
  if (error.kind === 'stale') {
    return moved
      ? {
          tone: 'warn',
          title: 'The move did not happen.',
          body: `${cardNumber(task.id)} changed while you were looking at it, and it is ${statusLabels[task.status]} now. The latest is shown.`,
          editsDependencies: false,
        }
      : {
          tone: 'warn',
          title: 'This card changed while you were looking at it.',
          body: 'The latest is shown. What you typed is still in the open control, and saving it again replaces what the card holds now.',
          editsDependencies: false,
        };
  }
  return {
    tone: 'crit',
    title: '',
    body: moved
      ? `${error.message} ${error.unconfirmed ? `The board is being re-read; as far as this page knows ${where}` : `The move did not happen: ${where}`}.`
      : error.message,
    editsDependencies: false,
  };
};
