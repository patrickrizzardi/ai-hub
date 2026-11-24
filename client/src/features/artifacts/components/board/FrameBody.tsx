import type { ReactElement } from 'react';
import { useEffect, useLayoutEffect, useRef } from 'react';

import type { View } from '@/components/canvas/view';
import { Markdown } from '@/components/ui/Markdown';
import { cx } from '@/lib/cx';

import type { ArtifactDetail, ArtifactFrame, ArtifactMark } from '../../api/types';
import { DETAIL_ZOOM_MIN } from '../../logic/boardView';
import type { Placement, WheelInput } from '../../logic/boardView';
import type { PageSize, PageWheel } from '../../logic/frameMessage';
import { readPage, startProbing } from '../../logic/pageHeight';
import { markShapes } from '../../logic/markShapes';
import type { MarkTool, Point } from '../../logic/marks';
import { anchorOf } from '../../logic/marks';
import type { MarkDraftState } from '../../useMarkDraft';
import { MARKDOWN_BLEED, useMarkDraft } from '../../useMarkDraft';
import type { FrameBridge } from '../ArtifactFrame';
import { ArtifactFrame as HtmlFrame } from '../ArtifactFrame';
import { CommentPopover } from '../CommentPopover';
import { MarkOverlay } from '../MarkOverlay';
import type { EarlierMarks } from '../MarkToolbar';

/** The reading column of a Markdown frame, as in the viewer. */
const MARKDOWN_COLUMN = 760;
const POPOVER_WIDTH = 336;
const POPOVER_HEIGHT = 240;

interface LiveFrameProps {
  readonly artifact: ArtifactDetail;
  readonly frame: ArtifactFrame;
  /** This frame's marks, every version. */
  readonly marks: ReadonlyArray<ArtifactMark>;
  /** Where the frame sits in the world, and the height its page measured. */
  readonly placement: Placement;
  readonly view: View;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly tool: MarkTool;
  readonly earlier: EarlierMarks;
  readonly selectedMarkId: number | null;
  /** Some frame has a mark waiting for its comment. */
  readonly locked: boolean;
  /** The pointer goes to the canvas (Space or Ctrl held, or a drag under way), not the page. */
  readonly shielded: boolean;
  readonly narrow: boolean;
  /** The page's whole height, in page px, on load and whenever it changes. */
  readonly onHeight: (frameId: string, height: number) => void;
  /** A wheel turn over the page, as the canvas takes it; the anchor is in the canvas's own px. */
  readonly onWheel: (input: WheelInput, anchor: Point) => void;
  readonly onDrafting: (frameId: string, discard: (() => void) | null) => void;
  readonly onLockedPointer: () => void;
  readonly onMarkSaved: (frameId: string, markId: number) => void;
  readonly onMarkSelect: (frameId: string, markId: number) => void;
}

/** Where the comment box sits beside its mark on the canvas, kept inside the canvas. */
const popoverAt = ({
  at,
  origin,
  zoom,
  canvas,
}: {
  readonly at: Point;
  readonly origin: Point;
  readonly zoom: number;
  readonly canvas: { readonly width: number; readonly height: number };
}): { left: number; top: number } => ({
  left: Math.max(8, Math.min(origin.x + at.x * zoom + 40, canvas.width - POPOVER_WIDTH)),
  top: Math.max(8, Math.min(origin.y + at.y * zoom - 40, canvas.height - POPOVER_HEIGHT)),
});

const Popover = ({
  marking,
  position,
  narrow,
}: {
  readonly marking: MarkDraftState;
  readonly position: { left: number; top: number };
  readonly narrow: boolean;
}): ReactElement | null => {
  const { draft } = marking;
  if (draft === null) {
    return null;
  }
  const box = (
    <CommentPopover
      key={`${draft.shape.type}-${draft.shape.points.length}-${draft.shape.points[0]?.x}`}
      number={marking.nextNumber}
      shape={draft.shape.type}
      version={draft.version}
      element={draft.element}
      saving={marking.saving}
      problem={marking.problem}
      onSave={marking.save}
      onDiscard={marking.discard}
      className={narrow ? 'fixed inset-x-2 bottom-[72px] !w-auto' : ''}
    />
  );
  return narrow ? (
    box
  ) : (
    <div className="absolute z-[6]" style={position}>
      {box}
    </div>
  );
};

/**
 * One frame on the canvas: its page at the frame's width and its whole measured height, scaled by
 * the zoom, with its marks in a screen-space layer over it. Nothing scrolls inside it, so a mark's
 * page point maps through the frame's placement and the zoom (screen = (frame.x + page.x) * zoom +
 * pan); the overlay does the scaling so the pen and the badges keep their size. A Markdown frame's
 * marks hang on the overlay's own box, the reading column plus its bleed, clipped to the frame.
 * An HTML frame reports its page's height through the sandbox bridge; a Markdown frame is measured
 * here. Both are drawn at every zoom: only the marks hide below DETAIL_ZOOM_MIN.
 */
export const LiveFrame = ({
  artifact,
  frame,
  marks,
  placement,
  view,
  canvas,
  tool,
  earlier,
  selectedMarkId,
  locked,
  shielded,
  narrow,
  onHeight,
  onWheel,
  onDrafting,
  onLockedPointer,
  onMarkSaved,
  onMarkSelect,
}: LiveFrameProps): ReactElement => {
  const { k: zoom } = view;
  const isHtml = frame.kind === 'html';
  const bridge = useRef<FrameBridge | null>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const marking = useMarkDraft({
    artifact,
    frame,
    bridge,
    documentRef,
    scale: zoom,
    onSaved: (markId) => onMarkSaved(frame.id, markId),
  });

  const drafting = marking.draft !== null;
  const discardRef = useRef(marking.discard);
  discardRef.current = marking.discard;
  useEffect(() => {
    onDrafting(frame.id, drafting ? (): void => discardRef.current() : null);
    return (): void => onDrafting(frame.id, null);
  }, [frame.id, drafting, onDrafting]);

  // a Markdown frame is as tall as its content: measured here, again whenever it changes
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (isHtml || content === null) {
      return undefined;
    }
    const measure = (): void => onHeight(frame.id, Math.ceil(content.offsetHeight));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return (): void => observer.disconnect();
  }, [isHtml, frame.id, onHeight]);

  // a page is measured at the probe height (logic/pageHeight.ts): back to it when its layout
  // changes, a new document or a new stored width, but not on the first run, which is at the probe
  const pageHeight = useRef(startProbing());
  const probed = useRef(false);
  useEffect(() => {
    if (!isHtml) {
      return;
    }
    if (probed.current) {
      pageHeight.current = startProbing();
      onHeight(frame.id, pageHeight.current.height);
    }
    probed.current = true;
  }, [isHtml, frame.id, frame.content, frame.width, onHeight]);

  const rect = {
    x: placement.x * zoom + view.x,
    y: placement.y * zoom + view.y,
    width: placement.width * zoom,
    height: placement.height * zoom,
  };
  const documentWidth = Math.min(MARKDOWN_COLUMN, placement.width);
  const documentLeft = (placement.width - documentWidth) / 2;
  // the overlay's box inside the clip: the whole frame for HTML, the reading column plus its bleed for Markdown
  const overlayBox = isHtml
    ? { left: 0, top: 0, width: '100%', height: '100%' }
    : {
        left: (documentLeft - MARKDOWN_BLEED) * zoom,
        top: 0,
        width: (documentWidth + MARKDOWN_BLEED * 2) * zoom,
        height: '100%',
      };
  const overlayOrigin: Point = {
    x: rect.x + (isHtml ? 0 : (documentLeft - MARKDOWN_BLEED) * zoom),
    y: rect.y,
  };
  const drawn =
    zoom < DETAIL_ZOOM_MIN
      ? []
      : markShapes(
          { marks, version: artifact.version, earlier, selectedId: selectedMarkId },
          marking,
        );

  const pageWheel = (wheel: PageWheel): void =>
    onWheel(wheel, { x: rect.x + wheel.x * zoom, y: rect.y + wheel.y * zoom });
  const pageSized = (size: PageSize): void => {
    const next = readPage(pageHeight.current, size);
    if (next !== pageHeight.current) {
      pageHeight.current = next;
      onHeight(frame.id, next.height);
    }
  };

  return (
    <>
      <div
        style={{
          left: rect.x,
          top: rect.y,
          width: placement.width,
          height: placement.height,
          transform: `scale(${zoom})`,
        }}
        className={cx(
          'bg-white absolute origin-top-left overflow-hidden shadow-[0_0_0_1px_var(--color-line-strong)]',
          shielded && 'pointer-events-none',
        )}
      >
        {isHtml ? (
          <HtmlFrame
            html={frame.content}
            title={frame.label}
            bridgeRef={bridge}
            onMetrics={pageSized}
            onWheel={pageWheel}
          />
        ) : (
          <div className="size-full bg-region">
            <div ref={contentRef}>
              <div
                ref={documentRef}
                style={{ width: documentWidth, marginLeft: documentLeft }}
                className="relative px-2 pt-2 pb-10"
              >
                <div data-artifact-root>
                  <Markdown source={frame.content} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
      {zoom < DETAIL_ZOOM_MIN ? null : (
        <div
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
          className="pointer-events-none absolute z-[1] overflow-hidden"
        >
          <MarkOverlay
            marks={drawn}
            tool={tool}
            scale={zoom}
            locked={locked}
            onShape={marking.draw}
            onSelect={(key) => key !== 'draft' && onMarkSelect(frame.id, Number(key))}
            onLockedPointer={onLockedPointer}
            style={overlayBox}
          />
        </div>
      )}
      {marking.draft === null ? null : (
        <Popover
          marking={marking}
          narrow={narrow}
          position={popoverAt({
            at: anchorOf(marking.draft.shape),
            origin: overlayOrigin,
            zoom,
            canvas,
          })}
        />
      )}
    </>
  );
};
