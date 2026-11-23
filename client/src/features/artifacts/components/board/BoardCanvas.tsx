import type { ReactElement, RefObject } from 'react';
import { useCallback, useRef, useState } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactBoard, BoardFrame } from '../../api/boardTypes';
import type { ArtifactDetail } from '../../api/types';
import type { Placement } from '../../logic/boardView';
import { screenRect, visibleFrameIds } from '../../logic/boardView';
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
import type { FrameHandle } from './FrameBody';
import { LiveFrame, PlaceholderFrame } from './FrameBody';
import { ZoomControls } from './ZoomControls';

export interface FrameMark {
  readonly artifactId: string;
  readonly markId: number;
}

interface BoardCanvasProps {
  readonly board: ArtifactBoard;
  readonly details: ReadonlyMap<string, ArtifactDetail | undefined>;
  readonly failed: ReadonlySet<string>;
  readonly boardView: BoardView;
  readonly tool: MarkTool;
  readonly earlier: EarlierMarks;
  readonly selectedFrameId: string | null;
  readonly selectedMark: FrameMark | null;
  readonly narrow: boolean;
  /** Versions that just changed under an agent's update, for the live cue. */
  readonly liveIds: ReadonlySet<string>;
  readonly bridges: RefObject<Map<string, FrameHandle>>;
  readonly onSelectFrame: (id: string | null) => void;
  readonly onMarkSaved: (artifactId: string, markId: number) => void;
  readonly onMarkSelect: (artifactId: string, markId: number) => void;
  /** Chief dropped a move or a resize: send the new placement. */
  readonly onPlace: (frame: BoardFrame, placement: Placement, settled: () => void) => void;
}

const placementOf = (frame: BoardFrame): Placement => ({
  x: frame.x,
  y: frame.y,
  width: frame.width,
  height: frame.height,
});

/**
 * The pan-and-zoom canvas (docs/mockups/artifact-boards.html, screen 2). Frames sit at their stored
 * placement; each is drawn at screen size by the viewport (screen = world * zoom + pan). Only the
 * frames that meet the canvas run live pages; the rest are placeholders. A frame's name tag is its
 * drag handle and a selected frame's corners resize it, each drop sending one PATCH.
 */
export const BoardCanvas = ({
  board,
  details,
  failed,
  boardView,
  tool,
  earlier,
  selectedFrameId,
  selectedMark,
  narrow,
  liveIds,
  bridges,
  onSelectFrame,
  onMarkSaved,
  onMarkSelect,
  onPlace,
}: BoardCanvasProps): ReactElement => {
  const { view, canvas, canvasRef, fitAllFrames, zoomBy, zoomTo100, zoomToFrame } = boardView;
  const [drafting, setDrafting] = useState<ReadonlySet<string>>(new Set());
  const discards = useRef(new Map<string, () => void>());
  const registerDrafting = useCallback((artifactId: string, discard: (() => void) | null): void => {
    const had = discards.current.has(artifactId);
    if (discard === null) {
      discards.current.delete(artifactId);
    } else {
      discards.current.set(artifactId, discard);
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
  const registerBridge = useCallback(
    (artifactId: string, handle: FrameHandle | null): void => {
      if (handle === null) {
        bridges.current.delete(artifactId);
      } else {
        bridges.current.set(artifactId, handle);
      }
    },
    [bridges],
  );
  const dropSelection = useCallback((): void => {
    onSelectFrame(null);
    discardAll();
  }, [onSelectFrame, discardAll]);

  const gestures = useFrameGestures(board.frames, view, onPlace);
  const { spaceHeld, modifierHeld } = useCanvasKeys({
    view: boardView,
    selectedFrameId,
    onEscape: dropSelection,
  });
  useCanvasWheel(boardView);
  // Phone (mockup, Phone): with Interact one finger pans and two pinch, even over a live page, so
  // the canvas takes the touch instead of the page inside the frame.
  const touchPans = narrow && tool === 'interact';
  const pointer = useCanvasPointer(boardView, spaceHeld || touchPans, () => onSelectFrame(null));

  const placed = board.frames.map((frame) => ({
    frame,
    placement: gestures.dragged[frame.artifact.id] ?? placementOf(frame),
  }));
  const visible = visibleFrameIds(
    placed.map((entry) => ({ id: entry.frame.artifact.id, ...entry.placement })),
    view,
    canvas,
  );

  const shielded = spaceHeld || touchPans || modifierHeld || gestures.active || pointer.panning;
  const empty = board.frames.length === 0;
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
      aria-label="Board canvas"
      className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-region select-none ${cursor}`}
    >
      {placed.map(({ frame, placement }) => {
        const { id } = frame.artifact;
        const detail = details.get(id);
        const rect = screenRect(placement, view);
        const version = detail?.version ?? frame.artifact.latestVersion;
        const onScreen = visible.has(id);
        let status = 'loads when on screen';
        if (onScreen) {
          status = failed.has(id) ? 'could not be loaded' : 'loading…';
        }
        let body = (
          <PlaceholderFrame
            frame={frame}
            rect={rect}
            placement={placement}
            zoom={view.zoom}
            version={version}
            status={status}
          />
        );
        if (onScreen && detail !== undefined) {
          body = (
            <LiveFrame
              artifact={detail}
              placement={placement}
              view={view}
              canvas={canvas}
              tool={tool}
              earlier={earlier}
              selectedMarkId={selectedMark?.artifactId === id ? selectedMark.markId : null}
              locked={drafting.size > 0}
              shielded={shielded}
              narrow={narrow}
              onDrafting={registerDrafting}
              onLockedPointer={discardAll}
              onMarkSaved={onMarkSaved}
              onMarkSelect={onMarkSelect}
              register={registerBridge}
            />
          );
        }
        return (
          <div key={id}>
            {body}
            <FrameChrome
              frame={frame}
              rect={rect}
              zoom={view.zoom}
              canvasWidth={canvas.width}
              size={placement}
              version={version}
              selected={selectedFrameId === id}
              live={liveIds.has(id)}
              unsent={(detail?.marks ?? []).filter((mark) => mark.sentAt === null).length}
              editable={!narrow}
              onSelect={() => onSelectFrame(id)}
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
            <b className="text-body font-medium">No frames on this board yet</b>
            <p className="m-0 text-ui text-dim">
              Agents place artifacts here with{' '}
              <span className="font-mono">artifact_board_frames</span> or make new ones onto it with{' '}
              <span className="font-mono">artifact_create</span>.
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
