import { noticeOf, secondsLeftOf, UNDO_SECONDS } from './editLogic';
import { reportFailure } from './dom';
import { shownMarks } from './layerMarks';
import { closeEdit } from './markEdit';
import { requestChange } from './markRequest';
import type { LayerContext, ShownMark } from './types';

const NOTE_SHOWN_MS = 4000;
const TICK_MS = 1000;

export const secondsLeft = (context: LayerContext): number =>
  context.state.undo === null ? 0 : secondsLeftOf(context.state.undo.deadline, Date.now());

const clearUndo = (context: LayerContext): void => {
  const { undo } = context.state;
  if (undo === null) {
    return;
  }
  window.clearInterval(undo.timer);
  context.state.undo = null;
  context.actions.render();
};

const watchUndo = (context: LayerContext): void => {
  const tick = (): void => {
    if (secondsLeft(context) === 0) {
      clearUndo(context);
      return;
    }
    const counter = context.elements.panel.querySelector('.undo .t');
    if (counter !== null && context.state.undo?.over === false) {
      counter.textContent = `${secondsLeft(context)} s`;
    }
  };
  window.clearInterval(context.state.undo?.timer);
  if (context.state.undo !== null) {
    context.state.undo.timer = window.setInterval(tick, TICK_MS);
  }
};

const rowPosition = (context: LayerContext, mark: ShownMark): number =>
  shownMarks(context)
    .filter((candidate) => candidate.frame === mark.frame)
    .findIndex((candidate) => candidate.key === mark.key);

const reloaded = async (context: LayerContext): Promise<void> =>
  new Promise<void>((resolve) => {
    context.actions.reload(resolve);
  });

export const deleteMark = async (context: LayerContext, mark: ShownMark): Promise<void> => {
  const { id } = mark;
  if (id === null) {
    return;
  }
  context.state.rowProblem = null;
  context.state.savedKey = null;
  const position = rowPosition(context, mark);
  const result = await requestChange(context, id, 'delete', null);
  if (!result.ok) {
    if (result.failure === 'off') {
      context.state.setting = 'read';
    }
    context.state.rowProblem = {
      id,
      spec: noticeOf(result.failure, 'delete', {
        retry: () => {
          deleteMark(context, mark).catch(reportFailure);
        },
        copyText: '',
        signInHref: location.href,
        reason: result.reason,
      }),
    };
    context.actions.render();
    return;
  }
  if (context.state.editing?.id === id) {
    closeEdit(context);
  }
  window.clearInterval(context.state.undo?.timer);
  context.state.undo = {
    id,
    badge: mark.badge,
    frame: mark.frame,
    position,
    deadline: Date.now() + UNDO_SECONDS * 1000,
    timer: 0,
    note: null,
    over: false,
  };
  watchUndo(context);
  await reloaded(context);
  context.actions.render();
  context.elements.panel.querySelector<HTMLElement>('.undo button')?.focus();
};

export const undoDelete = async (context: LayerContext): Promise<void> => {
  const { undo } = context.state;
  if (undo === null || undo.over) {
    return;
  }
  const result = await requestChange(context, undo.id, 'undelete', null);
  if (result.ok) {
    clearUndo(context);
    await reloaded(context);
    context.actions.render();
    return;
  }
  const tooLate = result.failure === 'deleted';
  undo.note = tooLate
    ? 'Too late to undo: the deletion stands.'
    : 'Not brought back: the hub didn’t answer. Try again.';
  undo.over = tooLate;
  if (tooLate) {
    undo.deadline = Date.now() + NOTE_SHOWN_MS;
  }
  context.actions.render();
};
