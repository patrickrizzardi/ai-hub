import type { ReactElement } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { clamp } from '@/lib/clamp';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import type { ElementSize } from '@/lib/useElementSize';

import type { ArtifactDetail, ArtifactFrame, ArtifactMark, MarkShape } from '../api/types';
import { shiftShape, watchedOf } from '../logic/anchors';
import type { FoundAnchor, PageScroll } from '../logic/frameMessage';
import { pageKindOf } from '../logic/proofFrames';
import { markShapes } from '../logic/markShapes';
import type { MarkTool, Point } from '../logic/marks';
import { anchorOf, badgeOf } from '../logic/marks';
import type { MarkDraftState } from '../useMarkDraft';
import { MARKDOWN_BLEED, useMarkDraft } from '../useMarkDraft';
import type { FrameBridge } from './ArtifactFrame';
import { ArtifactFrame as HtmlFrame } from './ArtifactFrame';
import { CommentPopover } from './CommentPopover';
import { MarkOverlay } from './MarkOverlay';
import type { EarlierMarks } from './MarkToolbar';
import { PageBody } from './PageBody';

const POPOVER_WIDTH = 336;
/** How much of the page is kept above and left of a mark when it is scrolled to. */
const REVEAL_MARGIN = { x: 200, y: 150 };

/** A request to scroll a mark into view; a new `nonce` asks again for the same mark. */
export interface Reveal {
  readonly markId: number;
  readonly nonce: number;
}

const popoverPlace = (
  draft: NonNullable<MarkDraftState['draft']>,
  scroll: Point,
  scale: number,
  box: ElementSize,
): { left: number; top: number } => {
  const at = anchorOf(draft.shape);
  return {
    left: clamp((at.x - scroll.x) * scale + 40, 8, Math.max(8, box.width - POPOVER_WIDTH)),
    top: Math.max(8, (at.y - scroll.y) * scale - 40),
  };
};

interface FramePaneProps {
  readonly artifact: ArtifactDetail;
  readonly frame: ArtifactFrame;
  /** This frame's marks, every version. */
  readonly marks: ReadonlyArray<ArtifactMark>;
  /** The area the pane fills, in screen px. */
  readonly box: ElementSize;
  /** Screen px per page px: 1 in Tabs, the column's shared scale in Side by side. */
  readonly scale: number;
  readonly tool: MarkTool;
  readonly earlier: EarlierMarks;
  readonly selectedMarkId: number | null;
  readonly reveal: Reveal | null;
  /** Some pane has a mark waiting for its comment. */
  readonly locked: boolean;
  readonly narrow: boolean;
  readonly onDrafting: (frameId: string, discard: (() => void) | null) => void;
  readonly onLockedPointer: () => void;
  readonly onMarkSaved: (frameId: string, markId: number) => void;
  readonly onMarkSelect: (frameId: string, markId: number) => void;
  readonly redraw: { readonly markId: number; readonly shape: MarkShape | null } | null;
  readonly onRedrawn: (shape: MarkShape) => void;
  readonly onImageSize?: (size: { width: number; height: number }) => void;
}

/** Where a Markdown frame's reading column sits in its scrolling box, in page px. */
interface MarkdownGeometry {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly columnLeft: number;
  readonly columnTop: number;
}

const NO_GEOMETRY: MarkdownGeometry = { scrollX: 0, scrollY: 0, columnLeft: 0, columnTop: 0 };

/**
 * One frame's page in a fixed-size box, with its marks over it. An HTML page is a sandboxed iframe
 * that scrolls inside the box and reports where; a Markdown page is the hub's renderer in a box that
 * scrolls. At a scale under 1 the page is laid out at its natural width and shrunk with a CSS
 * transform, so the pen and the badges, drawn in a screen-space layer over it, keep their size.
 * A mark's points are the page's own pixels (a Markdown mark's are the reading column's plus its
 * bleed), so the overlay maps them through the page's scroll and the scale.
 */
export const FramePane = ({
  artifact,
  frame,
  marks,
  box,
  scale,
  tool,
  earlier,
  selectedMarkId,
  reveal,
  locked,
  narrow,
  onDrafting,
  onLockedPointer,
  onMarkSaved,
  onMarkSelect,
  redraw,
  onRedrawn,
  onImageSize,
}: FramePaneProps): ReactElement => {
  const page = pageKindOf(frame);
  const isHtml = page === 'html';
  const bridge = useRef<FrameBridge | null>(null);
  const scrollBox = useRef<HTMLDivElement>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  const [htmlScroll, setHtmlScroll] = useState<PageScroll>({ scrollX: 0, scrollY: 0 });
  const [anchors, setAnchors] = useState<ReadonlyMap<number, Point>>(new Map());
  const [geometry, setGeometry] = useState<MarkdownGeometry>(NO_GEOMETRY);
  const marking = useMarkDraft({
    artifact,
    frame,
    bridge,
    documentRef,
    scale,
    pageScroll: { x: htmlScroll.scrollX, y: htmlScroll.scrollY },
    onSaved: (markId) => onMarkSaved(frame.id, markId),
  });

  const drafting = marking.draft !== null;
  const discardRef = useRef(marking.discard);
  discardRef.current = marking.discard;
  useEffect(() => {
    onDrafting(frame.id, drafting ? (): void => discardRef.current() : null);
    return (): void => onDrafting(frame.id, null);
  }, [frame.id, drafting, onDrafting]);

  const readGeometry = useCallback((): void => {
    const scroller = scrollBox.current;
    const column = documentRef.current;
    if (scroller === null || column === null) {
      return;
    }
    const next: MarkdownGeometry = {
      scrollX: scroller.scrollLeft,
      scrollY: scroller.scrollTop,
      columnLeft: column.offsetLeft,
      columnTop: column.offsetTop,
    };
    setGeometry((held) =>
      held.scrollX === next.scrollX &&
      held.scrollY === next.scrollY &&
      held.columnLeft === next.columnLeft &&
      held.columnTop === next.columnTop
        ? held
        : next,
    );
  }, []);
  const ready = box.width > 0 && box.height > 0;
  useLayoutEffect(() => {
    const scroller = scrollBox.current;
    if (isHtml || scroller === null || typeof ResizeObserver !== 'function') {
      return undefined;
    }
    readGeometry();
    const observer = new ResizeObserver(readGeometry);
    observer.observe(scroller);
    return (): void => observer.disconnect();
  }, [isHtml, ready, readGeometry]);

  // The overlay's origin is the page's top-left for HTML and the reading column's, less its bleed,
  // for Markdown, so its scroll is the page's own offset by that origin.
  const scroll: Point = isHtml
    ? { x: htmlScroll.scrollX, y: htmlScroll.scrollY }
    : {
        x: geometry.scrollX - (geometry.columnLeft - MARKDOWN_BLEED),
        y: geometry.scrollY - geometry.columnTop,
      };

  const scrollPageBy = (deltaX: number, deltaY: number): void => {
    if (isHtml) {
      bridge.current?.scrollBy(deltaX / scale, deltaY / scale);
    } else {
      scrollBox.current?.scrollBy(deltaX / scale, deltaY / scale);
    }
  };

  // Showing a mark scrolls the page to it. A frame that has not loaded yet cannot be told, so the
  // request waits for its first scroll report.
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const loaded = useRef(false);
  const pendingReveal = useRef<Reveal | null>(null);
  const showMark = (request: Reveal): void => {
    const mark = marksRef.current.find((candidate) => candidate.id === request.markId);
    if (mark === undefined) {
      return;
    }
    const at = badgeOf(shiftShape(mark.shape, anchors.get(mark.id)));
    if (isHtml) {
      bridge.current?.scrollTo(
        Math.max(0, at.x - REVEAL_MARGIN.x),
        Math.max(0, at.y - REVEAL_MARGIN.y),
      );
    } else {
      scrollBox.current?.scrollTo({
        top: Math.max(0, (documentRef.current?.offsetTop ?? 0) + at.y - REVEAL_MARGIN.y),
      });
    }
  };
  const showMarkRef = useRef(showMark);
  showMarkRef.current = showMark;
  useEffect(() => {
    if (reveal === null) {
      return;
    }
    if (isHtml && !loaded.current) {
      pendingReveal.current = reveal;
      return;
    }
    showMarkRef.current(reveal);
  }, [reveal, isHtml]);
  const anchorsFound = (found: ReadonlyArray<FoundAnchor>): void =>
    setAnchors(new Map(found.map((entry) => [entry.id, { x: entry.x, y: entry.y }])));
  const pageScrolled = (reported: PageScroll): void => {
    setHtmlScroll(reported);
    if (!loaded.current) {
      loaded.current = true;
      if (pendingReveal.current !== null) {
        showMarkRef.current(pendingReveal.current);
        pendingReveal.current = null;
      }
    }
  };

  const drawn = markShapes(
    { marks, version: artifact.version, earlier, selectedId: selectedMarkId, anchors, redraw },
    marking,
  );
  const redrawShape = (shape: MarkShape): void =>
    inBackground(marking.anchored(shape).then(onRedrawn));
  const { draft } = marking;
  const comment =
    draft === null ? null : (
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

  return (
    <div className="relative size-full overflow-hidden">
      {ready ? (
        // absolute: the page is laid out at its own (wider) width before it is scaled down, and
        // that width must not count towards the column's size
        <div
          style={{
            width: box.width / scale,
            height: box.height / scale,
            ...(scale === 1 ? {} : { transform: `scale(${scale})` }),
          }}
          className="absolute top-0 left-0 origin-top-left"
        >
          {isHtml ? (
            <HtmlFrame
              html={frame.content}
              title={frame.label}
              bridgeRef={bridge}
              onScroll={pageScrolled}
              onAnchors={anchorsFound}
              watching={watchedOf(marks)}
            />
          ) : (
            <div
              ref={scrollBox}
              onScroll={readGeometry}
              className="relative size-full overflow-auto bg-region"
            >
              <PageBody
                page={page}
                frame={frame}
                artifactId={artifact.id}
                documentRef={documentRef}
                onImageSize={onImageSize}
              />
            </div>
          )}
        </div>
      ) : null}
      {ready ? (
        <MarkOverlay
          marks={drawn}
          tool={tool}
          scroll={scroll}
          scale={scale}
          locked={locked}
          onShape={redraw === null ? marking.draw : redrawShape}
          onSelect={(key) => key !== 'draft' && onMarkSelect(frame.id, Number(key))}
          onLockedPointer={onLockedPointer}
          onWheel={scrollPageBy}
          className="inset-0 size-full"
        />
      ) : null}
      {draft === null || comment === null ? null : (
        <div
          className={cx('z-[5]', narrow ? '' : 'absolute')}
          style={narrow ? undefined : popoverPlace(draft, scroll, scale, box)}
        >
          {comment}
        </div>
      )}
    </div>
  );
};
