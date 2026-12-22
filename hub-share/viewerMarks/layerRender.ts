import { badgeWord } from './badgeNumbers';
import { makeSvgElement, reportFailure } from './dom';
import type { PageShape } from './geometry';
import { renderInk } from './ink';
import type { InkMark } from './ink';
import { renderPanel } from './panel';
import { SHAPE_NAMES } from './shapeNames';
import { nextBadge, shownMarks } from './layerMarks';
import { canAdd, currentFrame, frameDrawable, layoutScale } from './layerView';
import { deleteMark, secondsLeft, undoDelete } from './markDelete';
import { refreshEditBox, startEdit } from './markEdit';
import type { LayerContext } from './types';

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
      email: mark.email,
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
      email: context.myEmail,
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
      email: context.myEmail,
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

const renderWho = (context: LayerContext): void => {
  const { who } = context.elements;
  if (!canAdd(context)) {
    who.replaceChildren(...context.viewOnlyNodes.map((node) => node.cloneNode(true)));
    who.classList.remove('signed');
    return;
  }
  const shield = makeSvgElement(
    'svg',
    { class: 'ico', viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    who,
  );
  const strokeLook = {
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.4,
    'stroke-linejoin': 'round',
  };
  makeSvgElement(
    'path',
    { ...strokeLook, d: 'M8 1.8 13 3.6v4c0 3.2-2.2 5.4-5 6.6-2.8-1.2-5-3.4-5-6.6v-4z' },
    shield,
  );
  makeSvgElement('path', { ...strokeLook, d: 'm5.7 8 1.6 1.6 3-3.2' }, shield);
  const signedInAs = document.createElement('b');
  signedInAs.textContent = context.myEmail;
  who.replaceChildren(shield, ' Signed in as ', signedInAs);
  who.classList.add('signed');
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
        signedIn: context.myEmail !== '',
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
