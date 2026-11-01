import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useMemo, useState } from 'react';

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
import { membersOf, messageOf } from './editorCore';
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
    const stillLed = rest.some((row) => row.kind === 'delegate' && row.toSeatId === line.toSeatId);
    return stillLed
      ? 'Removed the delegate line.'
      : `Removed the delegate line. ${name(line.toSeatId)} has no delegator now.`;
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

/** "1 seat is" or "3 seats are", with the verb that follows. */
const seatsAre = (count: number, singular: string, plural: string): string =>
  `${count} ${count === 1 ? `seat ${singular}` : `seats ${plural}`}`;

export interface EditActions {
  readonly actions: InspectorActions;
  /** The seats whose removal is waiting on the confirm, if any. */
  readonly removing: ReadonlyArray<number> | null;
  /** How many other seats the removal waiting on the confirm leaves unattached. */
  readonly removingUnattached: number;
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
 * back brief, kind and ends, removing a line, a seat or a group of seats (after a confirm), and
 * placing a new seat.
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
  const [asked, setRemoving] = useState<ReadonlyArray<number> | null>(null);
  const { drawing, built, seats, canvas, select, notify, clearTransient } = core;
  // The seats asked to be removed that the chart still has: one a second tab deleted, or one an
  // earlier part of this removal already took out, drops off, and the dialog closes once none is left.
  const removing = useMemo(() => {
    const live = asked?.filter((id) => seats.has(id)) ?? [];
    return live.length === 0 ? null : live;
  }, [asked, seats]);

  const actions: InspectorActions = {
    setMaxRunning: async (seatId, maxRunning) =>
      outcome(async () => patchSeat.mutateAsync({ id: seatId, body: { maxRunning } })),
    askRemoveSeats: (seatIds) => setRemoving(seatIds.length === 0 ? null : seatIds),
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

  const removingUnattached = removing === null ? 0 : unattachedByRemoving(drawing, removing).size;

  // Each seat is deleted on its own request, all at once. A seat whose delete went through leaves the
  // cached chart with its lines; the ones that failed stay waiting on the confirm, with the reason.
  const confirmRemoveSeat = async (): Promise<string | null> => {
    if (removing === null) {
      return null;
    }
    const loose = removingUnattached;
    const results = await Promise.allSettled(
      removing.map(async (id) => deleteSeat.mutateAsync(id)),
    );
    const failed = removing.filter((_id, i) => results[i]?.status === 'rejected');
    const reason = results.find((result) => result.status === 'rejected');
    if (reason !== undefined) {
      setRemoving(failed);
      return messageOf(reason.reason);
    }
    const names = removing.map((id) => seats.get(id)?.name ?? 'the seat');
    notify(
      `Removed ${names.length > 2 ? `${names.length} seats` : names.join(' and ')}.${
        loose === 0 ? '' : ` ${seatsAre(loose, 'is', 'are')} unattached now.`
      }`,
    );
    select(null);
    setRemoving(null);
    return null;
  };

  const removeSelection = (): void => {
    if (selection?.kind === 'line') {
      inBackground(removeLine(selection.id));
    } else if (selection?.kind === 'ownerLine') {
      inBackground(removeOwnerLine(selection.id));
    } else {
      // a seat, or a group; the owner is never removed
      const { ids } = membersOf(selection);
      if (ids.length > 0) {
        setRemoving(ids);
      }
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
        // a seat of a selected group takes the group with it
        setRemoving(membersOf(selection).ids.includes(id) ? membersOf(selection).ids : [id]);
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
    removingUnattached,
    cancelRemove: () => setRemoving(null),
    confirmRemoveSeat,
    removeLine,
    removeOwnerLine,
    canvasKey,
    seatKeyDown,
    addSeat,
  };
};
