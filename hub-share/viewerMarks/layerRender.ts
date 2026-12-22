import { badgeWord } from './badgeNumbers';
import { reportFailure } from './dom';
import type { PageShape } from './geometry';
import { initialsOf } from './geometry';
import { renderInk } from './ink';
import type { InkMark } from './ink';
import { initialsOfGuestName, initialsOfMark, isGuest, isOutside } from './markIdentity';
import { renderPanel } from './panel';
import { SHAPE_NAMES } from './shapeNames';
import { nextBadge, shownMarks } from './layerMarks';
import { canAdd, currentFrame, frameDrawable, layoutScale } from './layerView';
import { deleteMark, secondsLeft, undoDelete } from './markDelete';
import { refreshEditBox, startEdit } from './markEdit';
import { renderWho } from './whoBar';
import type { LayerContext } from './types';

const ownInk = (context: LayerContext): Pick<InkMark, 'outside' | 'unchecked' | 'initials'> =>
  context.identity === 'guest'
    ? { outside: true, unchecked: true, initials: initialsOfGuestName(context.guest.name() ?? '') }
    : { outside: true, unchecked: false, initials: initialsOf(context.myEmail) };

const previewShape = (context: LayerContext): PageShape | null => {
  const { stroke } = context.state;
  if (stroke === null || stroke.points.length < 2) {
    return null;
  }
  const [first] = stroke.points;
  const last = stroke.points[stroke.points.length - 1];
  if (first === undefined || last === undefined) {
    return null;
  }
  return { type: stroke.type, points: stroke.type === 'freehand' ? stroke.points : [first, last] };
};

export const renderInkNow = (context: LayerContext): void => {
  const { ink } = context.elements;
  const frame = currentFrame(context);
  if (!context.state.marksOn || !frameDrawable(context)) {
    ink.replaceChildren();
    return;
  }
  const { draft, editing } = context.state;
  const redrawing = editing !== null && editing.redraw !== null ? editing : null;
  const marks: Array<InkMark> = shownMarks(context)
    .filter((mark) => mark.frame === frame)
    .map((mark) => ({
      key: mark.key,
      badge: mark.badge,
      outside: isOutside(mark),
      unchecked: isGuest(mark),
      initials: initialsOfMark(mark),
      shape: mark.shape,
      selected: mark.key === context.state.selectedKey,
      draft: false,
      old: redrawing?.id === mark.id,
    }));
  const redrawn = redrawing?.redraw?.shape ?? null;
  if (redrawing !== null && redrawn !== null && redrawing.frame === frame) {
    marks.push({
      key: 'redraw',
      badge: redrawing.badge,
      ...ownInk(context),
      shape: redrawn,
      selected: false,
      draft: true,
      old: false,
    });
  }
  const live = draft !== null && draft.frame === frame ? draft.shape : previewShape(context);
  if (live !== null) {
    marks.push({
      key: 'draft',
      badge: draft === null ? nextBadge(context) : draft.badge,
      ...ownInk(context),
      shape: live,
      selected: false,
      draft: true,
      old: false,
    });
  }
  renderInk(ink, marks, {
    scroll: context.frames.scrolls[frame - 1] ?? { x: 0, y: 0 },
    scale: layoutScale(context),
    onSelect: context.actions.selectMark,
  });
};

const toolReason = (context: LayerContext): string =>
  context.state.setting === 'write'
    ? "Marks can't be drawn on this kind of page."
    : 'The owner turned off adding marks. You can still read them.';

const renderTools = (context: LayerContext): void => {
  const { toolbar, marksOn, tool, editing } = context.state;
  context.elements.toolsRow.hidden = !marksOn || toolbar === null;
  toolbar?.setUsable(canAdd(context) && frameDrawable(context), toolReason(context));
  if (editing !== null && editing.redraw !== null) {
    const name = (SHAPE_NAMES[editing.tool] ?? editing.tool).toLowerCase();
    toolbar?.restrictTo(
      editing.tool,
      `Redrawing mark ${badgeWord(editing.badge)}: draw a new ${name}. Esc keeps the old one.`,
    );
  }
  toolbar?.setTool(tool);
};

const renderTabs = (context: LayerContext): void => {
  const marks = shownMarks(context);
  context.frames.tabLinks.forEach((link, order) => {
    link.querySelector('i')?.remove();
    const count = marks.filter((mark) => mark.frame === order + 1).length;
    if (count > 0) {
      const chip = document.createElement('i');
      chip.textContent = String(count);
      chip.title = `${count} marks`;
      link.append(chip);
    }
  });
};

const renderToggle = (context: LayerContext): void => {
  const { toggle, toggleCount } = context.elements;
  const total = context.state.listed.length;
  toggleCount.textContent = String(total);
  toggle.setAttribute('aria-pressed', String(context.state.marksOn));
  toggle.setAttribute(
    'aria-label',
    `Marks, ${total}, ${context.state.marksOn ? 'shown' : 'hidden'}`,
  );
};

const editRow = (context: LayerContext, key: string): void => {
  const mark = shownMarks(context).find((candidate) => candidate.key === key);
  if (mark !== undefined && canAdd(context)) {
    startEdit(context, mark);
  }
};

const removeRow = (context: LayerContext, key: string): void => {
  const mark = shownMarks(context).find((candidate) => candidate.key === key);
  if (mark !== undefined && canAdd(context)) {
    deleteMark(context, mark).catch(reportFailure);
  }
};

export const renderChrome = (context: LayerContext): void => {
  const { state, elements, frames } = context;
  renderToggle(context);
  renderTabs(context);
  renderWho(context);
  renderTools(context);
  elements.panel.hidden = !state.marksOn;
  if (state.marksOn) {
    const refocus = state.editing?.box.hasFocus() === true;
    renderPanel(
      elements.panel,
      {
        frame: currentFrame(context),
        frameNames: frames.names,
        marks: shownMarks(context),
        load: state.load,
        setting: state.setting,
        participant: context.startedWrite,
        publicLink: context.publicLink,
        guest: context.identity === 'guest',
        selectedKey: state.selectedKey,
        savedKey: state.savedKey,
        pageDrawable: frameDrawable(context),
        editable: canAdd(context),
        turnedOff: context.startedWrite && state.setting === 'read',
        editing:
          state.editing === null
            ? null
            : {
                id: state.editing.id,
                frame: state.editing.frame,
                badge: state.editing.badge,
                toolName: SHAPE_NAMES[state.editing.tool] ?? state.editing.tool,
                element: state.editing.box.element,
              },
        undo:
          state.undo === null
            ? null
            : {
                frame: state.undo.frame,
                position: state.undo.position,
                badge: state.undo.badge,
                seconds: secondsLeft(context),
                note: state.undo.note,
                over: state.undo.over,
              },
        rowProblem: state.rowProblem,
      },
      {
        edit: (key) => editRow(context, key),
        remove: (key) => removeRow(context, key),
        undo: () => {
          undoDelete(context).catch(reportFailure);
        },
        select: context.actions.selectMark,
        goToFrame: context.actions.goToFrame,
        retry: () => context.actions.reload(),
      },
    );
    refreshEditBox(context);
    if (refocus) {
      state.editing?.box.focus();
    }
  }
  elements.ink.classList.toggle(
    'pen',
    state.marksOn && canAdd(context) && state.tool !== 'interact' && frameDrawable(context),
  );
  renderInkNow(context);
};
