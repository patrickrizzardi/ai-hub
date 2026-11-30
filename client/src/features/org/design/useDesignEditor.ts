import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent, RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { BoxSelect, CanvasApi } from '@/components/canvas/Canvas';
import type { Agent } from '@/features/library/api/types';

import type { OrgChart } from '../api/types';
import type { Drawing, DrawingScene, LineVerdict, OWNER } from '../logic/chart';
import { drawingOf, sceneOf, touchedBy } from '../logic/chart';
import type { EditorCore, End, Linking, Refusal, Spot, Toast } from './editorCore';
import { membersOf, reconcileSelection, selectionOf } from './editorCore';
import type { InspectorActions, LineTarget, SeatInfo, Selection } from './Inspector';
import type { HandleSide } from './SeatNode';
import type { GroupBox } from './groupBoxes';
import { useEditActions } from './useEditActions';
import type { GroupRemoval, GroupTools } from './useGroupActions';
import { useGroupActions } from './useGroupActions';
import { useLineDraw } from './useLineDraw';
import { useSeatDrag } from './useSeatDrag';

export interface DesignEditor {
  readonly drawing: Drawing;
  readonly built: DrawingScene;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  /** The account's name, shown on the owner; empty when it has none. */
  readonly ownerName: string;
  readonly selection: Selection;
  /** The seats being dragged, one or a whole group. */
  readonly dragging: ReadonlySet<number>;
  readonly linking: Linking | null;
  readonly quick: ReadonlyMap<End, LineVerdict>;
  readonly liveVerdict: LineVerdict | null;
  readonly refusal: Refusal | null;
  readonly toast: Toast | null;
  /** The seats whose removal waits on the confirm, if any. */
  readonly removing: ReadonlyArray<number> | null;
  /** How many other seats that removal leaves unattached. */
  readonly removingUnattached: number;
  readonly unseated: ReadonlyArray<Agent>;
  readonly actions: InspectorActions;
  /** The group boxes to draw, round the seats where they are now. */
  readonly groupBoxes: ReadonlyArray<GroupBox>;
  readonly groupTools: GroupTools;
  readonly groupRemoval: GroupRemoval;
  readonly selectGroup: (groupId: number) => void;
  readonly pressSeat: (id: number, event: PointerEvent<HTMLElement>) => void;
  readonly pressOwner: (event: PointerEvent<HTMLElement>) => void;
  readonly pressHandle: (src: End, side: HandleSide, event: PointerEvent<HTMLElement>) => void;
  /** A click on empty canvas: clears the selection, unless Shift is held. */
  readonly backgroundPress: (event: { shiftKey: boolean }) => void;
  /** A drag on empty canvas: selects every seat its rectangle touches. */
  readonly boxSelect: BoxSelect;
  readonly selectLine: (id: string) => void;
  readonly canvasKey: (event: KeyboardEvent) => void;
  readonly seatKeyDown: (
    id: number | typeof OWNER,
  ) => (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly addSeat: (agent: Agent) => void;
  readonly makeConsult: () => void;
  readonly dismissRefusal: () => void;
  readonly cancelRemove: () => void;
  readonly confirmRemoveSeat: () => Promise<string | null>;
  /** The line whose removal waits on the confirm, if any. */
  readonly removingLine: LineTarget | null;
  readonly cancelRemoveLine: () => void;
  readonly confirmRemoveLine: () => Promise<string | null>;
}

/** What the side column shows of each seat: its agent's name, model and description. */
const seatInfos = (
  chart: OrgChart,
  agentsById: ReadonlyMap<number, Agent>,
): Map<number, SeatInfo> =>
  new Map(
    chart.seats.map((seat) => {
      const agent = agentsById.get(seat.agentId);
      const info: SeatInfo = {
        id: seat.id,
        agentId: seat.agentId,
        name: agent?.name ?? `agent ${seat.agentId}`,
        model: agent?.defaultModel ?? 'unknown',
        description: agent?.description ?? null,
        maxRunning: seat.maxRunning,
        groupId: seat.groupId,
      };
      return [seat.id, info];
    }),
  );

/**
 * The Design view's state and gestures: what is selected, where seats are held while one is dragged
 * or saved, the line being drawn, a refused drop, the toast. Every edit is checked against the
 * chart's rules before it is sent (logic/chart.ts), and the server's own refusal, when it still
 * refuses, is shown as it words it.
 */
export const useDesignEditor = (
  chart: OrgChart,
  agents: ReadonlyArray<Agent>,
  canvas: RefObject<CanvasApi | null>,
): DesignEditor => {
  // What was picked, which may name seats the chart has since lost (another tab deleted one, or a
  // group removal partly failed); `selection` below is that pick as the chart stands now.
  const [picked, select] = useState<Selection>(null);
  const [held, setHeld] = useState<ReadonlyMap<number, Spot>>(new Map());
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const stopTracking = useRef<(() => void) | null>(null);
  // the selection before a rectangle began, and whether the rectangle adds to it (Shift)
  const boxBase = useRef<{ selection: Selection; additive: boolean }>({
    selection: null,
    additive: false,
  });

  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const drawing = useMemo(
    () => drawingOf(chart, (id) => agentsById.get(id)?.name ?? `agent ${id}`, held),
    [chart, agentsById, held],
  );
  const built = useMemo(() => sceneOf(drawing), [drawing]);
  const seats = useMemo(() => seatInfos(chart, agentsById), [chart, agentsById]);
  const selection = useMemo(
    () => reconcileSelection(picked, new Set(seats.keys())),
    [picked, seats],
  );

  useEffect((): (() => void) => () => stopTracking.current?.(), []);
  useEffect((): (() => void) | undefined => {
    if (toast === null) {
      return undefined;
    }
    const timer = setTimeout(() => setToast(null), 7000);
    return (): void => clearTimeout(timer);
  }, [toast]);

  const notify = useCallback(
    (message: string, bad = false): void => setToast({ message, bad }),
    [],
  );
  const core: EditorCore = {
    chart,
    drawing,
    built,
    seats,
    canvas,
    selection,
    select,
    notify,
    clearTransient: () => {
      setRefusal(null);
      setToast((was) => (was?.bad === true ? null : was));
    },
    setRefusal,
    holdSeats: (at) => setHeld((was) => new Map([...was, ...at])),
    releaseSeats: (ids) => {
      const gone = new Set(ids);
      setHeld((was) => new Map([...was].filter(([id]) => !gone.has(id))));
    },
    keepTracking: (stop) => {
      stopTracking.current = stop;
    },
  };

  const { dragging, pressSeat, pressOwner } = useSeatDrag(core);
  const draw = useLineDraw(core, refusal);
  const edit = useEditActions(core, selection);
  const groups = useGroupActions(core);

  const boxSelect: BoxSelect = {
    begin: (additive) => {
      boxBase.current = { selection, additive };
      core.clearTransient();
    },
    change: (rect) => {
      const hit = touchedBy(drawing, rect);
      const { selection: before, additive } = boxBase.current;
      const was = membersOf(before);
      select(
        additive
          ? selectionOf([...was.ids, ...hit.seats], was.owner || hit.owner)
          : selectionOf(hit.seats, hit.owner),
      );
    },
    cancel: () => select(boxBase.current.selection),
  };

  return {
    drawing,
    built,
    seats,
    ownerName: chart.ownerName,
    selection,
    dragging,
    linking: draw.linking,
    quick: draw.quick,
    liveVerdict: draw.liveVerdict,
    refusal,
    toast,
    removing: edit.removing,
    removingUnattached: edit.removingUnattached,
    unseated: agents.filter((agent) => !chart.seats.some((seat) => seat.agentId === agent.id)),
    actions: edit.actions,
    groupBoxes: groups.boxes,
    groupTools: groups.tools,
    groupRemoval: groups.removal,
    selectGroup: groups.selectGroup,
    pressSeat,
    pressOwner,
    pressHandle: draw.pressHandle,
    backgroundPress: (event) => {
      if (event.shiftKey) {
        return;
      }
      select(null);
      core.clearTransient();
    },
    boxSelect,
    selectLine: (id) => {
      // scene keys: `l<id>` is a seat line, `o<id>` a line from the owner
      if (id.startsWith('l')) {
        select({ kind: 'line', id: Number(id.slice(1)) });
        core.clearTransient();
      } else if (id.startsWith('o')) {
        select({ kind: 'ownerLine', id: Number(id.slice(1)) });
        core.clearTransient();
      }
    },
    canvasKey: edit.canvasKey,
    seatKeyDown: edit.seatKeyDown,
    addSeat: edit.addSeat,
    makeConsult: draw.makeConsult,
    dismissRefusal: () => setRefusal(null),
    cancelRemove: edit.cancelRemove,
    confirmRemoveSeat: edit.confirmRemoveSeat,
    removingLine: edit.removingLine,
    cancelRemoveLine: edit.cancelRemoveLine,
    confirmRemoveLine: edit.confirmRemoveLine,
  };
};
