import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useState } from 'react';

import type { Agent } from '@/features/library/api/types';
import { inBackground } from '@/lib/background';

import {
  useCreateSeat,
  useDeleteLine,
  useDeleteOwnerLine,
  useDeleteSeat,
  usePatchLine,
  usePatchSeat,
} from '../api/queries';
import type { Drawing } from '../logic/chart';
import {
  freeSpot,
  lineChangeRefusal,
  OWNER,
  sceneOf,
  unattachedByRemoving,
  unattachedIds,
} from '../logic/chart';
import type { EditorCore } from './editorCore';
import { messageOf } from './editorCore';
import type { InspectorActions, Selection } from './Inspector';

/** What the toast says once a line is gone: for a delegate line, who is left unattached. */
const removedLineText = (
  line: Drawing['lines'][number] | undefined,
  drawing: Drawing,
  seats: EditorCore['seats'],
): string => {
  if (line === undefined) {
    return 'Removed the line.';
  }
  const name = (id: number): string => seats.get(id)?.name ?? 'the seat';
  if (line.kind === 'consult') {
    return `Removed the consult line from ${name(line.fromSeatId)} to ${name(line.toSeatId)}.`;
  }
  const rest = drawing.lines.filter((row) => row.id !== line.id);
  const loose = unattachedIds([line.fromSeatId, line.toSeatId], rest, drawing.ownerLines);
  if (loose.size === 0) {
    return `Removed the delegate line. ${name(line.toSeatId)} has no delegator now.`;
  }
  const names = [...loose].map(name);
  return `Removed the delegate line. ${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} unattached now.`;
};

/** What the toast says once a line from the owner is gone: and whether the seat is left unattached. */
const removedOwnerLineText = (
  line: Drawing['ownerLines'][number] | undefined,
  drawing: Drawing,
  seats: EditorCore['seats'],
): string => {
  if (line === undefined) {
    return 'Removed the line.';
  }
  const name = seats.get(line.seatId)?.name ?? 'the seat';
  const rest = drawing.ownerLines.filter((row) => row.id !== line.id);
  const loose = unattachedIds([line.seatId], drawing.lines, rest).has(line.seatId);
  return `Removed the line from you to ${name}.${loose ? ` ${name} is unattached now.` : ''}`;
};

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
  /** Removes a line from the owner, saying in the toast why it could not be. */
  readonly removeOwnerLine: (ownerLineId: number) => Promise<void>;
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
  const deleteOwnerLine = useDeleteOwnerLine();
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
      const line = drawing.lines.find((row) => row.id === lineId);
      return outcome(async () => {
        await deleteLine.mutateAsync(lineId);
        select(null);
        notify(removedLineText(line, drawing, seats));
      });
    },
    selectLine: (lineId) => select({ kind: 'line', id: lineId }),
    removeOwnerLine: async (ownerLineId) => {
      const line = drawing.ownerLines.find((row) => row.id === ownerLineId);
      return outcome(async () => {
        await deleteOwnerLine.mutateAsync(ownerLineId);
        select(null);
        notify(removedOwnerLineText(line, drawing, seats));
      });
    },
    selectOwnerLine: (ownerLineId) => select({ kind: 'ownerLine', id: ownerLineId }),
  };

  const removeLine = async (lineId: number): Promise<void> => {
    const refused = await actions.removeLine(lineId);
    if (refused !== null) {
      notify(refused, true);
    }
  };

  const removeOwnerLine = async (ownerLineId: number): Promise<void> => {
    const refused = await actions.removeOwnerLine(ownerLineId);
    if (refused !== null) {
      notify(refused, true);
    }
  };

  const confirmRemoveSeat = async (): Promise<string | null> => {
    if (removing === null) {
      return null;
    }
    const loose = unattachedByRemoving(drawing, removing).size;
    return outcome(async () => {
      await deleteSeat.mutateAsync(removing);
      notify(
        `Removed ${seats.get(removing)?.name ?? 'the seat'}.${
          loose === 0 ? '' : ` ${loose} ${loose === 1 ? 'seat is' : 'seats are'} unattached now.`
        }`,
      );
      select(null);
      setRemoving(null);
    });
  };

  const removeSelection = (): void => {
    if (selection?.kind === 'line') {
      inBackground(removeLine(selection.id));
    } else if (selection?.kind === 'ownerLine') {
      inBackground(removeOwnerLine(selection.id));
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
        ownerLines: drawing.ownerLines,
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
            `Added ${agent.name}. It is attached to nothing. Drag a line from You or another seat's bottom handle onto it to attach it.`,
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
    removeOwnerLine,
    canvasKey,
    seatKeyDown,
    addSeat,
  };
};
