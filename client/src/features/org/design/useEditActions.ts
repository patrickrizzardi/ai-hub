import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useMemo, useState } from 'react';

import type { Agent } from '@/features/library/api/types';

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
  unattachedByRemoving,
  unattachedIds,
} from '../logic/chart';
import type { EditorCore } from './editorCore';
import { membersOf, messageOf } from './editorCore';
import type { InspectorActions, LineTarget, Selection } from './Inspector';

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
  if (line.kind === 'observe') {
    return `Removed the observe line: ${name(line.fromSeatId)} no longer watches ${name(line.toSeatId)}.`;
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

/*
 * What the confirm for removing a line says: what goes, between which seats, and what that changes,
 * worked out with the same test the toast after it uses (unattachedIds): a seat is unattached once
 * it has no delegate line in or out and no line from the owner. A consult line attaches nothing.
 */
export const lineRemovalText = (
  target: LineTarget,
  drawing: Drawing,
  seats: EditorCore['seats'],
): { title: string; description: string } => {
  const name = (id: number): string => seats.get(id)?.name ?? `seat ${id}`;
  const end = 'The seats and their agents stay. This cannot be undone.';
  if (target.kind === 'ownerLine') {
    const line = drawing.ownerLines.find((row) => row.id === target.id);
    const seat = line === undefined ? 'the seat' : name(line.seatId);
    const rest = drawing.ownerLines.filter((row) => row.id !== target.id);
    const loose = line !== undefined && unattachedIds([line.seatId], drawing.lines, rest).size > 0;
    return {
      title: `Remove the line from you to ${seat}?`,
      description: `${seat} is no longer told it reports to you. ${
        loose
          ? 'The seat stays and is unattached again: it has no other line.'
          : 'The seat stays, attached by its other lines.'
      } This cannot be undone.`,
    };
  }
  const line = drawing.lines.find((row) => row.id === target.id);
  if (line === undefined) {
    return { title: 'Delete the line?', description: end };
  }
  const [from, to] = [name(line.fromSeatId), name(line.toSeatId)];
  if (line.kind === 'observe') {
    return {
      title: `Delete the observe line from ${from} to ${to}?`,
      description: `${from} no longer sees what ${to} says and can no longer send it suggestions. An observe line attaches nothing, so no seat is left unattached. ${end}`,
    };
  }
  if (line.kind === 'consult') {
    return {
      title: `Delete the consult line between ${from} and ${to}?`,
      description: `${from} and ${to} can no longer consult each other. A consult line attaches nothing, so no seat is left unattached. ${end}`,
    };
  }
  const rest = drawing.lines.filter((row) => row.id !== line.id);
  const loose = [...unattachedIds([line.fromSeatId, line.toSeatId], rest, drawing.ownerLines)].map(
    name,
  );
  const stillLed = rest.some((row) => row.kind === 'delegate' && row.toSeatId === line.toSeatId);
  let change = '';
  if (loose.length > 0) {
    change = ` ${loose.join(' and ')} ${loose.length > 1 ? 'become' : 'becomes'} unattached, with no delegate line and no line from you.`;
  } else if (!stillLed) {
    change = ` ${to} is left with no leader: no seat may dispatch it.`;
  }
  return {
    title: `Delete the delegate line from ${from} to ${to}?`,
    description: `${from} can no longer dispatch ${to}.${change} ${end}`,
  };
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
  /** The line whose removal is waiting on the confirm, if any. */
  readonly removingLine: LineTarget | null;
  readonly cancelRemoveLine: () => void;
  /** Removes the line waiting on the confirm; answers with the reason it could not be, or null. */
  readonly confirmRemoveLine: () => Promise<string | null>;
  readonly canvasKey: (event: KeyboardEvent) => void;
  readonly seatKeyDown: (
    id: number | typeof OWNER,
  ) => (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly addSeat: (agent: Agent) => void;
}

/**
 * The edits made from the side column, the keyboard and the Add seat menu: a seat's cap, a line's
 * back brief, kind and ends, removing a line, a seat or a group of seats (each after a confirm),
 * and placing a new seat.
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
  const [askedLine, setRemovingLine] = useState<LineTarget | null>(null);
  const { drawing, seats, canvas, select, notify, clearTransient } = core;
  // The seats asked to be removed that the chart still has: one a second tab deleted, or one an
  // earlier part of this removal already took out, drops off, and the dialog closes once none is left.
  const removing = useMemo(() => {
    const live = asked?.filter((id) => seats.has(id)) ?? [];
    return live.length === 0 ? null : live;
  }, [asked, seats]);
  // The line asked to be removed, while the chart still has it: one a second tab deleted closes the
  // dialog.
  const removingLine =
    askedLine !== null &&
    (askedLine.kind === 'line' ? drawing.lines : drawing.ownerLines).some(
      (row) => row.id === askedLine.id,
    )
      ? askedLine
      : null;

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
    askRemoveLine: setRemovingLine,
  };

  // The removal and its toast are the actions' own; a refusal stays in the dialog, beside its buttons.
  const confirmRemoveLine = async (): Promise<string | null> => {
    if (removingLine === null) {
      return null;
    }
    const reason = await (removingLine.kind === 'line'
      ? actions.removeLine(removingLine.id)
      : actions.removeOwnerLine(removingLine.id));
    if (reason === null) {
      setRemovingLine(null);
    }
    return reason;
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
    if (selection?.kind === 'line' || selection?.kind === 'ownerLine') {
      setRemovingLine({ kind: selection.kind, id: selection.id });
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
    const spot = freeSpot(drawing, view);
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
    removingLine,
    cancelRemoveLine: () => setRemovingLine(null),
    confirmRemoveLine,
    canvasKey,
    seatKeyDown,
    addSeat,
  };
};
