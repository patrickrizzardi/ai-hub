import type { ArtifactFrameLayout } from '@shared/validation/Artifact';
import type { ReactElement } from 'react';
import { useCallback, useRef, useState } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactDetail, ArtifactFrame } from '../../api/types';
import { screenRect } from '../../logic/boardView';
import type { MarkTool } from '../../logic/marks';
import type { BoardView } from '../../useBoardView';
import { ZOOM_STEP } from '../../useBoardView';
import {
  useCanvasKeys,
  useCanvasPointer,
  useCanvasWheel,
  useFrameGestures,
} from '../../useBoardInput';
import type { EarlierMarks } from '../MarkToolbar';
import { FrameChrome } from './FrameChrome';
import { LiveFrame } from './FrameBody';
import { ZoomControls } from './ZoomControls';

export interface FrameMark {
  readonly frameId: string;
  readonly markId: number;
}

interface BoardCanvasProps {
  readonly artifact: ArtifactDetail;
  /** Each frame's page height as it measured it, in page px. */
  readonly heights: Readonly<Record<string, number>>;
  readonly boardView: BoardView;
  readonly tool: MarkTool;
  readonly earlier: EarlierMarks;
  readonly selectedFrameId: string | null;
  readonly selectedMark: FrameMark | null;
  readonly narrow: boolean;
  readonly onSelectFrame: (id: string | null) => void;
  readonly onHeight: (frameId: string, height: number) => void;
  readonly onMarkSaved: (frameId: string, markId: number) => void;
  readonly onMarkSelect: (frameId: string, markId: number) => void;
  /** The owner dropped a move or a resize: send the new layout. */
  readonly onPlace: (
    frame: ArtifactFrame,
    layout: ArtifactFrameLayout,
    settled: () => void,
  ) => void;
}

/** A frame's height before its page has reported one. */
export const DEFAULT_FRAME_HEIGHT = 800;

/**
 * The pan-and-zoom canvas (docs/mockups/artifact-boards.html, screen 2). Frames sit at their stored
 * layout, each as tall as its page; every frame runs its live page at every zoom, drawn at screen
 * size by the viewport (screen = world * zoom + pan). The wheel and a drag on empty canvas pan and
 * zoom the canvas and never scroll a frame. A frame's label tag is its drag handle and a selected
 * frame's corners change its width, each drop sending one PATCH.
 */
export const BoardCanvas = ({
  artifact,
  heights,
  boardView,
  tool,
  earlier,
  selectedFrameId,
  selectedMark,
  narrow,
  onSelectFrame,
  onHeight,
  onMarkSaved,
  onMarkSelect,
  onPlace,
}: BoardCanvasProps): ReactElement => {
  const { frames, marks } = artifact;
  const { view, canvas, canvasRef, fitAllFrames, zoomBy, zoomTo100, zoomToFrame } = boardView;
  const [drafting, setDrafting] = useState<ReadonlySet<string>>(new Set());
  const discards = useRef(new Map<string, () => void>());
  const registerDrafting = useCallback((frameId: string, discard: (() => void) | null): void => {
    const had = discards.current.has(frameId);
    if (discard === null) {
      discards.current.delete(frameId);
    } else {
      discards.current.set(frameId, discard);
    }
    if (had !== (discard !== null)) {
      setDrafting(new Set(discards.current.keys()));
    }
  }, []);
  const discardAll = useCallback((): void => {
    for (const discard of [...discards.current.values()]) {
      discard();
    }
  }, []);
  const dropSelection = useCallback((): void => {
    onSelectFrame(null);
    discardAll();
  }, [onSelectFrame, discardAll]);

  const gestures = useFrameGestures(frames, view, onPlace);
  const { spaceHeld, modifierHeld } = useCanvasKeys({
    view: boardView,
    selectedFrameId,
    onEscape: dropSelection,
  });
  const applyWheel = useCanvasWheel(boardView);
  // Phone (mockup, Phone): with Interact one finger pans and two pinch, even over a live page, so
  // the canvas takes the touch instead of the page inside the frame.
  const touchPans = narrow && tool === 'interact';
  const pointer = useCanvasPointer(boardView, spaceHeld || touchPans, () => onSelectFrame(null));

  const shielded = spaceHeld || touchPans || modifierHeld || gestures.active || pointer.panning;
  const empty = frames.length === 0;
  let cursor = 'cursor-default';
  if (pointer.panning) {
    cursor = 'cursor-grabbing';
  } else if (spaceHeld) {
    cursor = 'cursor-grab';
  }
  return (
    <div
      ref={canvasRef}
      onPointerDown={pointer.onPointerDown}
      onPointerMove={pointer.onPointerMove}
      onPointerUp={pointer.onPointerUp}
      onPointerCancel={pointer.onPointerUp}
      aria-label="Canvas"
      className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-region select-none ${cursor}`}
    >
      {frames.map((frame) => {
        const layout = gestures.dragged[frame.id] ?? frame;
        const placement = {
          x: layout.x,
          y: layout.y,
          width: layout.width,
          height: heights[frame.id] ?? DEFAULT_FRAME_HEIGHT,
        };
        const frameMarks = marks.filter((mark) => mark.frameId === frame.id);
        const rect = screenRect(placement, view);
        return (
          <div key={frame.id}>
            <LiveFrame
              artifact={artifact}
              frame={frame}
              marks={frameMarks}
              placement={placement}
              view={view}
              canvas={canvas}
              tool={tool}
              earlier={earlier}
              selectedMarkId={selectedMark?.frameId === frame.id ? selectedMark.markId : null}
              locked={drafting.size > 0}
              shielded={shielded}
              narrow={narrow}
              onHeight={onHeight}
              onWheel={applyWheel}
              onDrafting={registerDrafting}
              onLockedPointer={discardAll}
              onMarkSaved={onMarkSaved}
              onMarkSelect={onMarkSelect}
            />
            <FrameChrome
              frame={frame}
              rect={rect}
              canvasWidth={canvas.width}
              size={placement}
              selected={selectedFrameId === frame.id}
              unsent={frameMarks.filter((mark) => mark.sentAt === null).length}
              editable={!narrow}
              onSelect={() => onSelectFrame(frame.id)}
              onMoveStart={(event) => gestures.startMove(frame, event)}
              onResizeStart={(corner, event) => gestures.startResize(frame, corner, event)}
            />
          </div>
        );
      })}
      {shielded ? <div aria-hidden="true" className="absolute inset-0 z-[5]" /> : null}
      {empty ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center p-6">
          <div className="grid max-w-[360px] justify-items-center gap-2 text-center">
            <Icon name="layers" size={28} className="text-dim" />
            <b className="text-body font-medium">No frames in this artifact</b>
            <p className="m-0 text-ui text-dim">
              Agents add frames to it with <span className="font-mono">artifact_update</span>.
            </p>
          </div>
        </div>
      ) : null}
      <ZoomControls
        zoom={view.zoom}
        empty={empty}
        frameSelected={selectedFrameId !== null}
        onFitAll={fitAllFrames}
        onZoomToFrame={() => selectedFrameId !== null && zoomToFrame(selectedFrameId)}
        onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
        onZoomIn={() => zoomBy(ZOOM_STEP)}
        onReset={zoomTo100}
      />
    </div>
  );
};
