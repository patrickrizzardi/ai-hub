import type { ReactElement } from 'react';

import type { Size, View } from '@/components/canvas/view';
import { midPoint } from '@/components/canvas/routing';
import { CanvasNotice } from '@/components/canvas/CanvasNotice';
import type { NoticeEdge } from '@/components/canvas/CanvasNotice';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';

import { checkLine, lineKey, OWNER, ownerLabel, ownerLineKey } from '../logic/chart';
import type { End } from './editorCore';
import type { DesignEditor } from './useDesignEditor';

interface OverlayProps {
  readonly editor: DesignEditor;
  readonly view: View;
  readonly size: Size;
}

/* The popover on a selected line: what it joins, and a way to remove it. */
const LinePopover = ({ editor, view, size }: OverlayProps): ReactElement | null => {
  const { selection, built, seats, linking, dragging } = editor;
  if (
    (selection?.kind !== 'line' && selection?.kind !== 'ownerLine') ||
    linking !== null ||
    dragging !== null
  ) {
    return null;
  }
  const fromOwner = selection.kind === 'ownerLine';
  const key = fromOwner ? ownerLineKey(selection.id) : lineKey(selection.id);
  const line = built.scene.lines.find((row) => row.id === key);
  if (line === undefined) {
    return null;
  }
  const anchor = midPoint(line.pts);
  const consult = line.kind === 'consult';
  const chip = { owner: 'From you', consult: 'Consult', delegate: 'Delegate' }[
    fromOwner ? 'owner' : line.kind
  ];
  const nameOf = (end: string): string =>
    end === OWNER ? ownerLabel(editor.ownerName) : (seats.get(Number(end))?.name ?? end);
  const left = clamp(anchor.x * view.k + view.x + 12, 8, Math.max(8, size.w - 360));
  const top = clamp(anchor.y * view.k + view.y + 12, 8, Math.max(8, size.h - 60));
  return (
    <CanvasNotice
      edge={consult ? 'consult' : 'delegate'}
      style={{ left, top }}
      className="z-[18] flex items-center gap-2 py-[7px] pr-2 pl-2.5"
    >
      <Badge size="sm">{chip}</Badge>
      <span>
        <b className="font-medium">{nameOf(line.from)}</b>{' '}
        <span className="text-faint">{consult ? 'asks' : '→'}</span>{' '}
        <b className="font-medium">{nameOf(line.to)}</b>
      </span>
      <Button
        variant="danger"
        size="sm"
        onClick={() =>
          void (fromOwner ? editor.removeOwnerLine(selection.id) : editor.removeLine(selection.id))
        }
      >
        Delete
      </Button>
    </CanvasNotice>
  );
};

const titleColour: Record<NoticeEdge, string> = {
  delegate: 'text-line-delegate',
  consult: 'text-line-consult',
  crit: 'text-crit',
  acc: 'text-acc',
};

interface Bubble {
  readonly target: End;
  readonly edge: NoticeEdge;
  readonly title: string;
  readonly message: string;
  /** A refused drop stays until dismissed and carries buttons; a live one follows the pointer. */
  readonly kept: boolean;
  readonly offerConsult: boolean;
}

const bubbleOf = (editor: DesignEditor): Bubble | null => {
  const { linking, liveVerdict, refusal } = editor;
  if (linking?.target !== undefined && linking.target !== null && liveVerdict !== null) {
    const kind = linking.kind === 'delegate' ? 'Delegate.' : 'Consult.';
    return liveVerdict.ok
      ? {
          target: linking.target,
          edge: linking.kind,
          title: kind,
          message: liveVerdict.message,
          kept: false,
          offerConsult: false,
        }
      : {
          target: linking.target,
          edge: 'crit',
          title: `${liveVerdict.title}.`,
          message: liveVerdict.message,
          kept: false,
          offerConsult: false,
        };
  }
  if (refusal !== null) {
    return {
      target: refusal.target,
      edge: 'crit',
      title: `${refusal.title}.`,
      message: refusal.message,
      kept: true,
      offerConsult: refusal.offerConsult && refusal.kind === 'delegate',
    };
  }
  return null;
};

/* The reason a drop works or is refused, beside the seat it is over. */
const BubbleView = ({ editor, view, size }: OverlayProps): ReactElement | null => {
  const bubble = bubbleOf(editor);
  if (bubble === null) {
    return null;
  }
  const box = editor.built.scene.boxes[String(bubble.target)];
  if (box === undefined) {
    return null;
  }
  const width = 300;
  const right = (box.x + box.w) * view.k + view.x;
  const leftEdge = box.x * view.k + view.x;
  let left = right + 10;
  if (left + width > size.w - 8) {
    left = leftEdge - width - 10;
  }
  left = clamp(left, 8, Math.max(8, size.w - width - 8));
  const top = clamp(box.y * view.k + view.y - 6, 8, Math.max(8, size.h - 150));
  const { refusal } = editor;
  const consultOk =
    bubble.offerConsult &&
    refusal !== null &&
    checkLine(
      editor.drawing,
      { from: refusal.src, to: refusal.target, kind: 'consult' },
      { route: false },
    ).ok;
  return (
    <CanvasNotice
      edge={bubble.edge}
      role={bubble.kept ? 'alert' : undefined}
      style={{ left, top, width }}
      className="z-[17] px-[11px] pt-[9px] pb-2.5 leading-[1.45]"
    >
      <b className={cx('mr-1 font-medium', titleColour[bubble.edge])}>{bubble.title}</b>
      {bubble.message}
      {bubble.kept ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {consultOk ? (
            <Button variant="secondary" size="sm" onClick={editor.makeConsult}>
              Make it a consult line
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={editor.dismissRefusal}>
            Dismiss
          </Button>
        </div>
      ) : null}
    </CanvasNotice>
  );
};

/** Everything drawn over the canvas at screen size: the line popover, the drop bubble, the toast. */
export const CanvasOverlay = ({ editor, view, size }: OverlayProps): ReactElement => (
  <>
    <LinePopover editor={editor} view={view} size={size} />
    <BubbleView editor={editor} view={view} size={size} />
    {editor.toast === null ? null : (
      <CanvasNotice
        edge={editor.toast.bad ? 'crit' : 'acc'}
        role="status"
        style={{ left: '50%', bottom: 14, transform: 'translateX(-50%)' }}
        className="z-[19] max-w-[min(560px,calc(100%-24px))] py-2 pr-3 pl-3"
      >
        {editor.toast.message}
      </CanvasNotice>
    )}
  </>
);
