import type { ReactElement, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';
import { cx } from '@/lib/cx';

import type { BoardFrame } from '../../api/boardTypes';
import type { ArtifactDetail } from '../../api/types';
import { DETAIL_ZOOM_MIN } from '../../logic/boardView';
import type { Placement, Viewport } from '../../logic/boardView';
import { markShapes } from '../../logic/markShapes';
import type { MarkTool, Point } from '../../logic/marks';
import { anchorOf } from '../../logic/marks';
import type { MarkDraftState } from '../../useMarkDraft';
import { MARKDOWN_BLEED, useMarkDraft } from '../../useMarkDraft';
import type { FrameBridge, FrameMetrics } from '../ArtifactFrame';
import { ArtifactFrame } from '../ArtifactFrame';
import { CommentPopover } from '../CommentPopover';
import { MarkOverlay } from '../MarkOverlay';
import type { EarlierMarks } from '../MarkToolbar';

/** The reading column of a Markdown frame, as in the viewer. */
const MARKDOWN_COLUMN = 760;
const POPOVER_WIDTH = 336;
const POPOVER_HEIGHT = 240;

const hatch =
  'repeating-linear-gradient(135deg, transparent 0 22px, rgba(255,255,255,0.025) 22px 44px)';

interface PlaceholderProps {
  readonly frame: BoardFrame;
  readonly rect: Placement;
  readonly placement: Placement;
  readonly zoom: number;
  readonly version: number;
  /** "loads when on screen" off screen; "loading…" while an on-screen frame's page is fetched; or why it failed. */
  readonly status: string;
}

/**
 * A frame that is not running a live page: surface colour with faint hatching, its kind icon, its
 * title and its version, drawn at the frame's own size and scaled with the board.
 */
export const PlaceholderFrame = ({
  frame,
  rect,
  placement,
  zoom,
  version,
  status,
}: PlaceholderProps): ReactElement => (
  <div
    data-placeholder
    style={{
      left: rect.x,
      top: rect.y,
      width: placement.width,
      height: placement.height,
      transform: `scale(${zoom})`,
      backgroundImage: hatch,
    }}
    className="absolute origin-top-left overflow-hidden bg-surface shadow-[inset_0_0_0_1px_var(--color-line-strong)]"
  >
    <div className="grid content-start justify-items-start gap-[18px] p-14 text-dim">
      <Icon name={frame.artifact.kind === 'html' ? 'html' : 'markdown'} size={64} />
      <b className="max-w-[80%] text-[40px] leading-[1.2] font-medium text-prose">
        {frame.artifact.title}
      </b>
      <span className="font-mono text-[30px] leading-[1.2]">
        v{version} · {status}
      </span>
    </div>
  </div>
);

/** What the board keeps of a live frame, to scroll it to a mark. */
export interface FrameHandle {
  readonly bridge: RefObject<FrameBridge | null>;
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly documentRef: RefObject<HTMLDivElement | null>;
}

interface LiveFrameProps {
  readonly artifact: ArtifactDetail;
  readonly placement: Placement;
  readonly view: Viewport;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly tool: MarkTool;
  readonly earlier: EarlierMarks;
  readonly selectedMarkId: number | null;
  /** Some frame has a mark waiting for its comment. */
  readonly locked: boolean;
  /** The pointer goes to the canvas (Space or Ctrl held, or a drag under way), not the page. */
  readonly shielded: boolean;
  readonly narrow: boolean;
  readonly onDrafting: (artifactId: string, discard: (() => void) | null) => void;
  readonly onLockedPointer: () => void;
  readonly onMarkSaved: (artifactId: string, markId: number) => void;
  readonly onMarkSelect: (artifactId: string, markId: number) => void;
  readonly register: (artifactId: string, handle: FrameHandle | null) => void;
}

/** Where the comment box sits beside its mark on the canvas, kept inside the canvas. */
const popoverAt = ({
  at,
  origin,
  scroll,
  zoom,
  canvas,
}: {
  readonly at: Point;
  readonly origin: Point;
  readonly scroll: Point;
  readonly zoom: number;
  readonly canvas: { readonly width: number; readonly height: number };
}): { left: number; top: number } => ({
  left: Math.max(
    8,
    Math.min(origin.x + (at.x - scroll.x) * zoom + 40, canvas.width - POPOVER_WIDTH),
  ),
  top: Math.max(
    8,
    Math.min(origin.y + (at.y - scroll.y) * zoom - 40, canvas.height - POPOVER_HEIGHT),
  ),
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
 * A frame on screen: the artifact's page at the frame's own size, scaled by the zoom, with its marks
 * in a screen-space layer over it. A mark's page point maps through the frame's placement and the
 * zoom (screen = (frame.x + page.x) * zoom + pan); the overlay does the scaling so the pen and the
 * badges keep their size. Marks of a frame hang on the overlay's own box, clipped to the frame.
 */
export const LiveFrame = ({
  artifact,
  placement,
  view,
  canvas,
  tool,
  earlier,
  selectedMarkId,
  locked,
  shielded,
  narrow,
  onDrafting,
  onLockedPointer,
  onMarkSaved,
  onMarkSelect,
  register,
}: LiveFrameProps): ReactElement => {
  const { zoom } = view;
  const isHtml = artifact.kind === 'html';
  const [metrics, setMetrics] = useState<FrameMetrics | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const bridge = useRef<FrameBridge | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  const scroll: Point = isHtml
    ? { x: metrics?.scrollX ?? 0, y: metrics?.scrollY ?? 0 }
    : { x: 0, y: scrollTop };
  const marking = useMarkDraft({
    artifact,
    bridge,
    documentRef,
    scroll,
    scale: zoom,
    onSaved: (markId) => onMarkSaved(artifact.id, markId),
  });

  const drafting = marking.draft !== null;
  const discardRef = useRef(marking.discard);
  discardRef.current = marking.discard;
  useEffect(() => {
    onDrafting(artifact.id, drafting ? (): void => discardRef.current() : null);
    return (): void => onDrafting(artifact.id, null);
  }, [artifact.id, drafting, onDrafting]);
  useEffect(() => {
    register(artifact.id, { bridge, scroller, documentRef });
    return (): void => register(artifact.id, null);
  }, [artifact.id, register]);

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
    zoom < DETAIL_ZOOM_MIN ? [] : markShapes(artifact, earlier, selectedMarkId, marking);
  const scrollMarkdown = (_x: number, y: number): void => {
    scroller.current?.scrollBy({ top: y });
  };

  return (
    <>
      <div
        data-live-frame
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
          <ArtifactFrame
            html={artifact.content}
            title={artifact.title}
            bridgeRef={bridge}
            onMetrics={setMetrics}
          />
        ) : (
          <div
            ref={scroller}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            className="size-full [scrollbar-width:none] overflow-y-auto bg-region"
          >
            <div
              ref={documentRef}
              style={{ width: documentWidth, marginLeft: documentLeft }}
              className="relative px-2 pt-2 pb-10"
            >
              <div data-artifact-root>
                <Markdown source={artifact.content} />
              </div>
            </div>
          </div>
        )}
      </div>
      {zoom < DETAIL_ZOOM_MIN ? null : (
        <div
          data-live-frame
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
          className="pointer-events-none absolute z-[1] overflow-hidden"
        >
          <MarkOverlay
            marks={drawn}
            tool={tool}
            scroll={scroll}
            scale={zoom}
            locked={locked}
            onShape={marking.draw}
            onSelect={(key) => key !== 'draft' && onMarkSelect(artifact.id, Number(key))}
            onLockedPointer={onLockedPointer}
            onWheel={isHtml ? (x, y) => bridge.current?.scrollBy(x, y) : scrollMarkdown}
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
            scroll,
            zoom,
            canvas,
          })}
        />
      )}
    </>
  );
};
