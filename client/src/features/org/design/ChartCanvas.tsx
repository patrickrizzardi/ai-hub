import type { ReactElement, Ref } from 'react';

import type { CanvasApi, CanvasItem, ShortcutGroup, View } from '@/components/canvas/Canvas';
import { Canvas } from '@/components/canvas/Canvas';
import type { DrawnPath } from '@/components/canvas/LineLayer';
import { LineLayer } from '@/components/canvas/LineLayer';
import { chipPoint } from '@/components/canvas/paths';
import type { Box, Point } from '@/components/canvas/routing';
import { Badge } from '@/components/ui/Badge';
import { Kbd } from '@/components/ui/Kbd';
import { Tooltip } from '@/components/ui/Tooltip';

import type { OrgChart } from '../api/types';
import { lineKey, ownerLineKey, OWNER, SEAT_H, SEAT_W, unattachedIds } from '../logic/chart';
import { CanvasOverlay } from './CanvasOverlay';
import { GroupBoxLayer } from './GroupBoxLayer';
import type { End } from './editorCore';
import { membersOf } from './editorCore';
import type { LinkRole } from './SeatNode';
import { useAltHeld } from './useAltHeld';
import { OwnerNode, SeatNode } from './SeatNode';
import type { DesignEditor } from './useDesignEditor';

const shortcuts: ReadonlyArray<ShortcutGroup> = [
  {
    title: 'Edit the chart',
    rows: [
      { label: 'Move a seat (snaps to 8px)', keys: 'Drag it' },
      { label: 'Delegate line', keys: 'Drag from the bottom handle' },
      { label: 'Consult line', keys: 'Drag from a side handle' },
      {
        label: 'Observe line',
        keys: (
          <>
            <Kbd>Alt</Kbd> (<Kbd>Option</Kbd> on a Mac) and drag from a side handle
          </>
        ),
      },
      { label: 'Line from You to a seat', keys: 'Drag from the bottom handle of You' },
      { label: 'Select a line or a seat', keys: 'Click it' },
      {
        label: 'Select several seats',
        keys: (
          <>
            Drag a box on empty space, or <Kbd>Shift</Kbd> click
          </>
        ),
      },
      {
        label: 'Add to the selection',
        keys: (
          <>
            <Kbd>Shift</Kbd> click or <Kbd>Shift</Kbd> drag a box
          </>
        ),
      },
      {
        label: 'Pan',
        keys: (
          <>
            <Kbd>Space</Kbd> drag, or the middle button
          </>
        ),
      },
      { label: 'Remove the selection', keys: <Kbd>Delete</Kbd> },
      { label: 'Cancel a drag, clear the selection', keys: <Kbd>Esc</Kbd> },
    ],
  },
];

const boxKey = (end: End): string => String(end);

/* How a seat looks while a line is dragged: the start, or a drop that would work or be refused. */
const linkRoleOf = (editor: DesignEditor, end: End): LinkRole | null => {
  const { linking, liveVerdict, quick } = editor;
  if (linking === null) {
    return null;
  }
  if (end === linking.src) {
    return { role: 'source', kind: linking.kind };
  }
  const current = linking.target === end;
  const verdict = current && liveVerdict !== null ? liveVerdict : quick.get(end);
  return { role: 'target', kind: linking.kind, ok: verdict?.ok === true, current };
};

/* Where the end of the line being dragged is: the pointer, or the port of the seat it would drop on. */
const previewEnd = (
  editor: DesignEditor,
  source: { x: number; y: number },
  target: Box | undefined,
): { x: number; y: number } => {
  const { linking, liveVerdict } = editor;
  const world = linking?.world ?? source;
  if (target === undefined || liveVerdict?.ok !== true) {
    return world;
  }
  if (linking?.kind === 'delegate') {
    return { x: target.x + target.w / 2, y: target.y };
  }
  const midX = target.x + target.w / 2;
  return { x: source.x < midX ? target.x : target.x + target.w, y: target.y + target.h / 2 };
};

/* The line being dragged out, from its handle to the pointer or to the seat it would drop on. */
const previewPath = (editor: DesignEditor): DrawnPath | null => {
  const { linking, built, liveVerdict } = editor;
  if (linking === null) {
    return null;
  }
  const { boxes } = built.scene;
  const src = boxes[boxKey(linking.src)];
  if (src === undefined) {
    return null;
  }
  const delegate = linking.kind === 'delegate';
  const sideX = linking.side === 'right' ? src.x + src.w : src.x;
  const start = {
    x: delegate ? src.x + src.w / 2 : sideX,
    y: delegate ? src.y + src.h : src.y + src.h / 2,
  };
  const target = linking.target === null ? undefined : boxes[boxKey(linking.target)];
  const end = previewEnd(editor, start, target);
  const lane = Math.max(start.y + 16, (start.y + end.y) / 2);
  const down: Array<Point> = [
    [start.x, start.y],
    [start.x, lane],
    [end.x, lane],
    [end.x, end.y],
  ];
  const across: Array<Point> = [
    [start.x, start.y],
    [end.x, start.y],
    [end.x, end.y],
  ];
  return {
    id: 'preview',
    kind: linking.kind,
    preview: true,
    bad: target !== undefined && liveVerdict?.ok !== true,
    pts: delegate ? down : across,
  };
};

/* A seat with its startup back brief on carries a small label on its delegate line. */
const BackBriefChips = ({
  chart,
  editor,
}: {
  readonly chart: OrgChart;
  readonly editor: DesignEditor;
}): ReactElement => (
  <>
    {chart.lines
      .filter((line) => line.kind === 'delegate' && line.backBrief)
      .map((line) => {
        const routed = editor.built.scene.lines.find((row) => row.id === lineKey(line.id));
        if (routed === undefined) {
          return null;
        }
        const at = chipPoint(routed.pts, 0.62);
        const to = editor.seats.get(line.toSeatId)?.name ?? 'The delegate';
        const from = editor.seats.get(line.fromSeatId)?.name ?? 'its delegator';
        return (
          <Tooltip
            key={line.id}
            content={`Startup back brief is on: ${to} restates the task and waits for ${from} to approve or add an addendum before it starts.`}
          >
            <span
              tabIndex={0}
              className="absolute z-[4] -translate-x-1/2 -translate-y-1/2"
              style={{ left: at.x, top: at.y }}
            >
              <Badge tone="accent" size="sm" mono>
                back brief
              </Badge>
            </span>
          </Tooltip>
        );
      })}
  </>
);

interface ChartCanvasProps {
  readonly canvasRef: Ref<CanvasApi>;
  readonly chart: OrgChart;
  readonly editor: DesignEditor;
  readonly savedView: View | null;
  readonly onSaveView: (view: View) => void;
}

/** The chart drawn on the canvas: the lines, the owner, the seats, and the notices over them. */
export const ChartCanvas = ({
  canvasRef,
  chart,
  editor,
  savedView,
  onSaveView,
}: ChartCanvasProps): ReactElement => {
  const { drawing, built, selection, linking, dragging } = editor;
  const altHeld = useAltHeld();
  const owner = built.scene.boxes[OWNER];
  const unattached = unattachedIds(
    drawing.seats.map((seat) => seat.id),
    drawing.lines,
    drawing.ownerLines,
  );
  const members = membersOf(selection);
  const selectedSeats = new Set(members.ids);
  const items: Array<CanvasItem> = [
    ...(owner === undefined
      ? []
      : [{ ...owner, ...(members.owner ? { tone: 'on' as const } : {}) }]),
    ...drawing.seats.map((seat) => ({
      x: seat.x,
      y: seat.y,
      w: SEAT_W,
      h: SEAT_H,
      ...(selectedSeats.has(seat.id) ? { tone: 'on' as const } : {}),
    })),
  ];
  const preview = previewPath(editor);
  const paths: Array<DrawnPath> = [
    ...built.scene.lines.map((line) => ({
      id: line.id,
      kind: line.kind,
      pts: line.pts,
      selected:
        (selection?.kind === 'line' && line.id === lineKey(selection.id)) ||
        (selection?.kind === 'ownerLine' && line.id === ownerLineKey(selection.id)),
    })),
    ...(preview === null ? [] : [preview]),
  ];
  return (
    <Canvas
      ref={canvasRef}
      label="Org chart canvas. Drag empty space to select seats, drag with the right button, or hold Space and drag, to pan, Control and scroll to zoom."
      items={items}
      shortcuts={shortcuts}
      linking={linking !== null}
      boxSelect={editor.boxSelect}
      initialView={savedView}
      onViewChange={onSaveView}
      onBackgroundClick={editor.backgroundPress}
      onKeyDown={editor.canvasKey}
      overlay={(cameraView, size) => (
        <CanvasOverlay editor={editor} view={cameraView} size={size} />
      )}
    >
      <GroupBoxLayer
        boxes={editor.groupBoxes}
        selectedId={selection?.kind === 'group' ? selection.id : null}
        onSelect={editor.selectGroup}
      />
      <LineLayer paths={paths} onSelect={editor.selectLine} />
      <BackBriefChips chart={chart} editor={editor} />
      {owner === undefined ? null : (
        <OwnerNode
          x={owner.x}
          y={owner.y}
          name={chart.ownerName}
          selected={members.owner}
          link={linkRoleOf(editor, OWNER)}
          onPress={editor.pressOwner}
          onHandle={(event) => editor.pressHandle(OWNER, 'bottom', event)}
          onKeyDown={editor.seatKeyDown(OWNER)}
        />
      )}
      {drawing.seats.map((seat) => {
        const info = editor.seats.get(seat.id);
        return (
          <SeatNode
            key={seat.id}
            id={seat.id}
            name={seat.name}
            model={info?.model ?? ''}
            maxRunning={info?.maxRunning ?? null}
            x={seat.x}
            y={seat.y}
            unattached={unattached.has(seat.id)}
            selected={selectedSeats.has(seat.id)}
            dragging={dragging.has(seat.id)}
            bad={built.bad.has(String(seat.id))}
            link={linkRoleOf(editor, seat.id)}
            observing={altHeld || linking?.kind === 'observe'}
            onPress={(event) => editor.pressSeat(seat.id, event)}
            onHandle={(side, event) => editor.pressHandle(seat.id, side, event)}
            onKeyDown={editor.seatKeyDown(seat.id)}
          />
        );
      })}
    </Canvas>
  );
};
