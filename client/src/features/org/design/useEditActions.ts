import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useState } from 'react';

import type { Agent } from '@/features/library/api/types';
import { inBackground } from '@/lib/background';

import {
  useCreateSeat,
  useDeleteLine,
  useDeleteSeat,
  usePatchLine,
  usePatchSeat,
} from '../api/queries';
import type { Drawing } from '../logic/chart';
import { freeSpot, lineChangeRefusal, OWNER, removalRefusal, sceneOf } from '../logic/chart';
import type { EditorCore } from './editorCore';
import { messageOf } from './editorCore';
import type { InspectorActions, Selection } from './Inspector';

/** Runs a write and answers with the reason it failed, or null when it went through. */
const outcome = async (write: () => Promise<unknown>): Promise<string | null> => {
  try {
    await write();
    return null;
  } catch (error) {
    return messageOf(error);
  }
};

export interface EditActions {
  readonly actions: InspectorActions;
  /** The seat whose removal is waiting on the confirm, if any. */
  readonly removing: number | null;
  readonly cancelRemove: () => void;
  readonly confirmRemoveSeat: () => Promise<string | null>;
  /** Removes a line; one the chart cannot lose says why in the toast. */
  readonly removeLine: (lineId: number) => Promise<void>;
  readonly canvasKey: (event: KeyboardEvent) => void;
  readonly seatKeyDown: (
    id: number | typeof OWNER,
  ) => (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly addSeat: (agent: Agent) => void;
}

/**
 * The edits made from the side column, the keyboard and the Add seat menu: a seat's cap, a line's
 * back brief, kind and ends, removing a line or a seat (after a confirm), and placing a new seat.
 * Each is checked against the chart's rules first, and a write that still fails reports the
 * server's own words.
 */
export const useEditActions = (core: EditorCore, selection: Selection): EditActions => {
  const createSeat = useCreateSeat();
  const patchSeat = usePatchSeat();
  const deleteSeat = useDeleteSeat();
  const patchLine = usePatchLine();
  const deleteLine = useDeleteLine();
  const [removing, setRemoving] = useState<number | null>(null);
  const { drawing, built, seats, canvas, select, notify, clearTransient } = core;

  const actions: InspectorActions = {
    setMaxRunning: async (seatId, maxRunning) =>
      outcome(async () => patchSeat.mutateAsync({ id: seatId, body: { maxRunning } })),
    askRemoveSeat: (seatId) => setRemoving(seatId),
    patchLine: async (lineId, body) => {
      const refused = lineChangeRefusal(drawing, lineId, {
        ...(body.kind === undefined ? {} : { kind: body.kind }),
        ...(body.fromSeatId === undefined ? {} : { fromSeatId: body.fromSeatId }),
        ...(body.toSeatId === undefined ? {} : { toSeatId: body.toSeatId }),
      });
      return refused ?? outcome(async () => patchLine.mutateAsync({ id: lineId, body }));
    },
    removeLine: async (lineId) => {
      const refused = removalRefusal(drawing, { line: lineId });
      if (refused !== null) {
        return refused;
      }
      return outcome(async () => {
        await deleteLine.mutateAsync(lineId);
        select(null);
        notify('Removed the line.');
      });
    },
    selectLine: (lineId) => select({ kind: 'line', id: lineId }),
  };

  const removeLine = async (lineId: number): Promise<void> => {
    const refused = await actions.removeLine(lineId);
    if (refused !== null) {
      notify(refused, true);
    }
  };

  const confirmRemoveSeat = async (): Promise<string | null> => {
    if (removing === null) {
      return null;
    }
    const refused = removalRefusal(drawing, { seat: removing });
    if (refused !== null) {
      return refused;
    }
    return outcome(async () => {
      await deleteSeat.mutateAsync(removing);
      notify(
        `Removed ${seats.get(removing)?.name ?? 'the seat'}. The seats below it are top-level now.`,
      );
      select(null);
      setRemoving(null);
    });
  };

  const removeSelection = (): void => {
    if (selection?.kind === 'line') {
      inBackground(removeLine(selection.id));
    } else if (selection?.kind === 'seat') {
      setRemoving(selection.id);
    }
  };

  const canvasKey = (event: KeyboardEvent): void => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      removeSelection();
    } else if (event.key === 'Escape') {
      select(null);
      clearTransient();
    }
  };

  const seatKeyDown =
    (id: number | typeof OWNER) =>
    (event: ReactKeyboardEvent<HTMLElement>): void => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select(id === OWNER ? { kind: 'owner' } : { kind: 'seat', id });
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && id !== OWNER) {
        event.preventDefault();
        setRemoving(id);
      } else if (event.key === 'Escape') {
        select(null);
      }
    };

  const addSeat = (agent: Agent): void => {
    const view = canvas.current?.visibleRect() ?? { x: 0, y: 0, w: 800, h: 600 };
    const had = new Set(built.errors);
    const spot = freeSpot(drawing, view, (x, y) => {
      const draft: Drawing = {
        seats: [...drawing.seats, { id: -1, name: agent.name, x, y }],
        lines: drawing.lines,
      };
      return sceneOf(draft).errors.every((error) => had.has(error));
    });
    if (spot === null) {
      notify(
        'There is no free room near the middle of the view. Pan to an empty part of the canvas.',
        true,
      );
      return;
    }
    createSeat.mutate(
      { agentId: agent.id, maxRunning: null, x: spot.x, y: spot.y },
      {
        onSuccess: (seat) => {
          select({ kind: 'seat', id: seat.id });
          notify(
            `Added ${agent.name} under you. Drag from a seat's bottom handle onto it to give it a delegator.`,
          );
        },
        onError: (error) => notify(messageOf(error), true),
      },
    );
  };

  return {
    actions,
    removing,
    cancelRemove: () => setRemoving(null),
    confirmRemoveSeat,
    removeLine,
    canvasKey,
    seatKeyDown,
    addSeat,
  };
};
