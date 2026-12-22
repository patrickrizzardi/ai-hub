import { buildCommentBox } from './comment';
import type { CommentIdentity } from './comment';
import { reportFailure } from './dom';
import { guestHeaders } from './guestRequest';
import { anchorOf, thinPoints } from './geometry';
import type { PagePoint, PageShape } from './geometry';
import { SHAPE_NAMES } from './shapeNames';
import { loadMarks, nextBadge, shownMarks } from './layerMarks';
import { layoutScale } from './layerView';
import type { ElementReport, LayerContext, LayerDraft } from './types';

export const sendToFrame = (
  context: LayerContext,
  frame: number,
  message: Record<string, unknown>,
): void => {
  context.frames.iframes[frame - 1]?.contentWindow?.postMessage(message, '*');
};

export const requestElement = async (
  context: LayerContext,
  frame: number,
  at: PagePoint,
): Promise<ElementReport | null> =>
  new Promise((resolve) => {
    const id = context.state.nextRequest;
    context.state.nextRequest += 1;
    const timer = window.setTimeout(() => {
      context.waiting.delete(id);
      resolve(null);
    }, context.limits.elementWaitMs);
    context.waiting.set(id, (report) => {
      window.clearTimeout(timer);
      resolve(report);
    });
    const scroll = context.frames.scrolls[frame - 1] ?? { x: 0, y: 0 };
    sendToFrame(context, frame, { type: 'elementAt', id, x: at.x - scroll.x, y: at.y - scroll.y });
  });

export const closeDraft = (context: LayerContext): void => {
  const { draft } = context.state;
  if (draft === null) {
    return;
  }
  draft.box.element.remove();
  context.state.draft = null;
  context.actions.render();
};

const failureText = async (response: Response): Promise<string> => {
  const fallback = `The mark could not be saved (${response.status}).`;
  try {
    const answered: unknown = await response.json();
    if (typeof answered === 'object' && answered !== null && 'error' in answered) {
      return `${String(answered.error)}.`;
    }
  } catch {
    return fallback;
  }
  return fallback;
};

const postMark = async (
  context: LayerContext,
  draft: LayerDraft,
  entry: { comment: string; guestName: string | null },
): Promise<Response> =>
  fetch(context.marksAddress, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...guestHeaders(context) },
    body: JSON.stringify({
      frame: draft.frame,
      shape: draft.element?.anchor ? { ...draft.shape, anchor: draft.element.anchor } : draft.shape,
      comment: entry.comment,
      ...(entry.guestName === null ? {} : { guestName: entry.guestName }),
      elementSelector: draft.element?.selector ?? null,
      elementSnippet: draft.element?.snippet ?? null,
    }),
  });

export const flashSaved = (context: LayerContext, key: string | null): void => {
  context.state.savedKey = key;
  window.clearTimeout(context.state.savedTimer);
  context.state.savedTimer = window.setTimeout(() => {
    context.state.savedKey = null;
    context.actions.render();
  }, context.limits.savedShownMs);
};

const rememberSaved = (context: LayerContext): void => {
  const own = shownMarks(context).filter((mark) => mark.mine);
  flashSaved(context, own[own.length - 1]?.key ?? null);
};

const settleSave = async (
  context: LayerContext,
  draft: LayerDraft,
  response: Response,
  saved: { guestName: string | null; removeLayer: () => void },
): Promise<void> => {
  const { removeLayer } = saved;
  if (response.status === 201) {
    if (saved.guestName !== null) {
      context.guest.rememberName(saved.guestName);
    }
    closeDraft(context);
    await loadMarks(context, removeLayer);
    rememberSaved(context);
    context.actions.render();
    return;
  }
  draft.saving = false;
  draft.box.setBusy(false);
  if (response.type === 'opaqueredirect' || response.status === 401) {
    draft.box.setProblem('Your sign-in ended. Your comment is kept.', true);
  } else if (response.status === 404) {
    context.state.setting = 'read';
    context.actions.render();
    draft.box.setProblem('The owner turned off adding marks. Your comment is kept below.', false);
  } else {
    draft.box.setProblem(`${await failureText(response)} Your comment is kept.`, false);
  }
};

const saveDraft = async (
  context: LayerContext,
  entry: { comment: string; guestName: string | null },
  removeLayer: () => void,
): Promise<void> => {
  const { draft } = context.state;
  if (draft === null || draft.saving) {
    return;
  }
  draft.saving = true;
  draft.box.setBusy(true);
  draft.box.setProblem(null, false);
  try {
    await settleSave(context, draft, await postMark(context, draft, entry), {
      guestName: entry.guestName,
      removeLayer,
    });
  } catch (error) {
    reportFailure(error);
    draft.saving = false;
    draft.box.setBusy(false);
    draft.box.setProblem('The mark could not be sent. Your comment is kept: try again.', false);
  }
};

const placeBox = (
  context: LayerContext,
  box: HTMLElement,
  shape: PageShape,
  frame: number,
): void => {
  const anchor = anchorOf(shape);
  const scroll = context.frames.scrolls[frame - 1] ?? { x: 0, y: 0 };
  const scale = layoutScale(context);
  const room = Math.max(8, context.elements.stage.clientWidth - context.limits.popoverWidth);
  box.style.left = `${Math.min(Math.max(8, (anchor.x - scroll.x) * scale + 40), room)}px`;
  box.style.top = `${Math.max(8, (anchor.y - scroll.y) * scale - 40)}px`;
};

export const thinned = (context: LayerContext, rawShape: PageShape): PageShape =>
  rawShape.type === 'freehand'
    ? { type: 'freehand', points: thinPoints(rawShape.points, context.limits.pointsMax) }
    : rawShape;

const commentIdentityOf = (context: LayerContext): CommentIdentity | null => {
  if (!context.publicLink) {
    return null;
  }
  return context.identity === 'guest'
    ? {
        kind: 'guest',
        name: context.guest.name(),
        keepsAcrossPages: context.guest.keepsAcrossPages(),
      }
    : { kind: 'verified', email: context.myEmail };
};

export const openDraft = (
  context: LayerContext,
  frame: number,
  rawShape: PageShape,
  removeLayer: () => void,
): void => {
  const shape = thinned(context, rawShape);
  const badge = nextBadge(context);
  const box = buildCommentBox({
    badge,
    shapeName: SHAPE_NAMES[shape.type] ?? shape.type,
    version: context.version,
    identity: commentIdentityOf(context),
    onSave: (comment, guestName) => {
      saveDraft(context, { comment, guestName }, removeLayer).catch(reportFailure);
    },
    onDiscard: () => {
      closeDraft(context);
      context.elements.toolsRow
        .querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
        ?.focus();
    },
  });
  placeBox(context, box.element, shape, frame);
  context.elements.stage.append(box.element);
  context.state.draft = { frame, shape, badge, box, element: null, saving: false };
  context.actions.render();
  box.focus();
  requestElement(context, frame, anchorOf(shape))
    .then((report) => {
      if (context.state.draft?.box === box) {
        context.state.draft.element = report;
      }
    })
    .catch(reportFailure);
};
