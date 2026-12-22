import { buildEditBox } from './editBox';
import { editBodyOf, noticeOf, withAnchor } from './editLogic';
import type { Failure } from './editLogic';
import { reportFailure } from './dom';
import { anchorOf } from './geometry';
import type { PageShape } from './geometry';
import { closeDraft, flashSaved, requestElement, thinned } from './layerDraft';
import { shownMarks } from './layerMarks';
import { currentFrame, frameDrawable } from './layerView';
import { requestChange } from './markRequest';
import { SHAPE_NAMES } from './shapeNames';
import type { EditSession, LayerContext, Redraw, ShownMark } from './types';

export const isRedrawing = (context: LayerContext): boolean =>
  context.state.editing !== null && context.state.editing.redraw !== null;

const focusRow = (context: LayerContext, id: string): void => {
  context.elements.panel.querySelector<HTMLElement>(`[data-id="${id}"] .pick`)?.focus();
};

const shapeLineOf = (session: EditSession): 'unchanged' | 'drawing' | 'drawn' => {
  if (session.redraw === null) {
    return 'unchanged';
  }
  return session.redraw.shape === null ? 'drawing' : 'drawn';
};

export const refreshEditBox = (context: LayerContext): void => {
  const { editing } = context.state;
  editing?.box.setShapeLine(shapeLineOf(editing), frameDrawable(context));
};

export const closeEdit = (context: LayerContext): void => {
  const { editing } = context.state;
  if (editing === null) {
    return;
  }
  context.state.editing = null;
  if (context.state.tool !== 'interact' && editing.redraw !== null) {
    context.state.tool = 'interact';
  }
  context.actions.render();
  focusRow(context, editing.id);
};

export const startEdit = (context: LayerContext, mark: ShownMark): void => {
  const { id } = mark;
  if (id === null) {
    return;
  }
  closeDraft(context);
  context.state.rowProblem = null;
  const box = buildEditBox({
    badge: mark.badge,
    toolName: SHAPE_NAMES[mark.shape.type] ?? mark.shape.type,
    tool: mark.shape.type,
    text: mark.comment,
    onSave: (typed) => {
      saveEdit(context, typed).catch(reportFailure);
    },
    onCancel: () => escapeEdit(context),
    onRedraw: () => startRedraw(context),
  });
  context.state.editing = {
    id,
    badge: mark.badge,
    frame: mark.frame,
    tool: mark.shape.type,
    comment: mark.comment,
    box,
    redraw: null,
    saving: false,
  };
  context.actions.selectMark(mark.key);
  refreshEditBox(context);
  box.focus();
};

export const escapeEdit = (context: LayerContext): void => {
  const { editing } = context.state;
  if (editing === null || editing.saving) {
    return;
  }
  if (editing.redraw === null) {
    closeEdit(context);
    return;
  }
  editing.redraw = null;
  context.state.tool = 'interact';
  refreshEditBox(context);
  context.actions.render();
};

export const startRedraw = (context: LayerContext): void => {
  const { editing } = context.state;
  if (editing === null || editing.saving) {
    return;
  }
  if (currentFrame(context) !== editing.frame) {
    context.actions.goToFrame(editing.frame);
  }
  editing.redraw = { shape: null, element: null };
  context.state.tool = editing.tool;
  refreshEditBox(context);
  context.actions.render();
};

export const takeRedrawShape = (
  context: LayerContext,
  frame: number,
  rawShape: PageShape,
): void => {
  const { editing } = context.state;
  if (editing === null || editing.redraw === null) {
    return;
  }
  if (frame !== editing.frame || rawShape.type !== editing.tool) {
    return;
  }
  const shape = thinned(context, rawShape);
  const redraw: Redraw = { shape, element: null };
  editing.redraw = redraw;
  refreshEditBox(context);
  context.actions.render();
  requestElement(context, frame, anchorOf(shape))
    .then((report) => {
      redraw.element = report;
    })
    .catch(reportFailure);
};

const noticeFor = (
  context: LayerContext,
  session: EditSession,
  failure: Failure,
  reason: string | null,
): void => {
  session.box.setNotice(
    noticeOf(failure, 'save', {
      retry: () => {
        saveEdit(context, session.box.typed()).catch(reportFailure);
      },
      copyText: session.box.typed(),
      signInHref: location.href,
      reason,
    }),
  );
  if (failure === 'deleted') {
    session.box.setShapeLine('gone', false);
  }
};

const redrawnShape = (session: EditSession): PageShape | null => {
  const { redraw } = session;
  if (redraw === null || redraw.shape === null) {
    return null;
  }
  return withAnchor(redraw.shape, redraw.element?.anchor ?? null);
};

export const saveEdit = async (context: LayerContext, typed: string): Promise<void> => {
  const { editing } = context.state;
  if (editing === null || editing.saving) {
    return;
  }
  if (typed.trim() === '') {
    editing.box.setNotice({
      tone: 'warn',
      icon: 'warn',
      lead: 'Write a comment first.',
      text: 'Cancel keeps the old one.',
      action: null,
    });
    return;
  }
  const body = editBodyOf(editing.comment, typed, redrawnShape(editing));
  if (body === null) {
    closeEdit(context);
    return;
  }
  editing.saving = true;
  editing.box.setBusy(true);
  editing.box.setNotice(null);
  const result = await requestChange(context, editing.id, 'edit', body);
  editing.saving = false;
  editing.box.setBusy(false);
  if (result.ok) {
    closeEdit(context);
    await new Promise<void>((resolve) => {
      context.actions.reload(resolve);
    });
    flashSaved(context, shownMarks(context).find((mark) => mark.id === editing.id)?.key ?? null);
    context.actions.render();
    return;
  }
  if (result.failure === 'off') {
    context.state.setting = 'read';
    context.actions.render();
  }
  noticeFor(context, editing, result.failure, result.reason);
};

const typingTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

export const attachEditKeys = (context: LayerContext): void => {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isRedrawing(context) && !typingTarget(event.target)) {
      escapeEdit(context);
    }
  });
};
