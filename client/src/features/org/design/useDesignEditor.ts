import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent, RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { CanvasApi } from '@/components/canvas/Canvas';
import type { Agent } from '@/features/library/api/types';

import type { OrgChart } from '../api/types';
import type { Drawing, DrawingScene, LineVerdict, OWNER } from '../logic/chart';
import { drawingOf, sceneOf } from '../logic/chart';
import type { EditorCore, End, Linking, Refusal, Spot, Toast } from './editorCore';
import type { InspectorActions, SeatInfo, Selection } from './Inspector';
import type { HandleSide } from './SeatNode';
import { useEditActions } from './useEditActions';
import { useLineDraw } from './useLineDraw';
import { useSeatDrag } from './useSeatDrag';

export interface DesignEditor {
  readonly drawing: Drawing;
  readonly built: DrawingScene;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  /** The account's name, shown on the owner; empty when it has none. */
  readonly ownerName: string;
  readonly selection: Selection;
  readonly dragging: number | null;
  readonly linking: Linking | null;
  readonly quick: ReadonlyMap<End, LineVerdict>;
  readonly liveVerdict: LineVerdict | null;
  readonly refusal: Refusal | null;
  readonly toast: Toast | null;
  readonly removing: number | null;
  readonly unseated: ReadonlyArray<Agent>;
  readonly actions: InspectorActions;
  readonly pressSeat: (id: number, event: PointerEvent<HTMLElement>) => void;
  readonly pressOwner: (event: PointerEvent<HTMLElement>) => void;
  readonly pressHandle: (src: End, side: HandleSide, event: PointerEvent<HTMLElement>) => void;
  readonly backgroundPress: () => void;
  readonly selectLine: (id: string) => void;
  readonly canvasKey: (event: KeyboardEvent) => void;
  readonly seatKeyDown: (
    id: number | typeof OWNER,
  ) => (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly addSeat: (agent: Agent) => void;
  readonly makeConsult: () => void;
  readonly dismissRefusal: () => void;
  readonly removeLine: (lineId: number) => Promise<void>;
  readonly removeOwnerLine: (ownerLineId: number) => Promise<void>;
  readonly cancelRemove: () => void;
  readonly confirmRemoveSeat: () => Promise<string | null>;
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
  const [selection, select] = useState<Selection>(null);
  const [held, setHeld] = useState<ReadonlyMap<number, Spot>>(new Map());
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const stopTracking = useRef<(() => void) | null>(null);

  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const drawing = useMemo(
    () => drawingOf(chart, (id) => agentsById.get(id)?.name ?? `agent ${id}`, held),
    [chart, agentsById, held],
  );
  const built = useMemo(() => sceneOf(drawing), [drawing]);
  const seats = useMemo(() => seatInfos(chart, agentsById), [chart, agentsById]);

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
    select,
    notify,
    clearTransient: () => {
      setRefusal(null);
      setToast((was) => (was?.bad === true ? null : was));
    },
    setRefusal,
    holdSeat: (id, at) => setHeld((was) => new Map(was).set(id, at)),
    releaseSeat: (id) =>
      setHeld((was) => {
        const next = new Map(was);
        next.delete(id);
        return next;
      }),
    keepTracking: (stop) => {
      stopTracking.current = stop;
    },
  };

  const { dragging, pressSeat } = useSeatDrag(core);
  const draw = useLineDraw(core, refusal);
  const edit = useEditActions(core, selection);

  const pressOwner = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || canvas.current?.panHeld() === true) {
      return;
    }
    event.stopPropagation();
    canvas.current?.focus();
    core.clearTransient();
    select({ kind: 'owner' });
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
    unseated: agents.filter((agent) => !chart.seats.some((seat) => seat.agentId === agent.id)),
    actions: edit.actions,
    pressSeat,
    pressOwner,
    pressHandle: draw.pressHandle,
    backgroundPress: () => {
      select(null);
      core.clearTransient();
    },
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
    removeLine: edit.removeLine,
    removeOwnerLine: edit.removeOwnerLine,
    cancelRemove: edit.cancelRemove,
    confirmRemoveSeat: edit.confirmRemoveSeat,
  };
};
