import { plural } from '@/lib/words';
import { useMemo, useState } from 'react';

import { useAssignGroup, useCreateGroup, useDeleteGroup, useRenameGroup } from '../api/queries';
import type { OrgGroup } from '../api/types';
import type { EditorCore } from './editorCore';
import { messageOf } from './editorCore';
import type { GroupBox } from './groupBoxes';
import { groupBoxes } from './groupBoxes';
import type { Outcome } from './Inspector';

/** What the side column does to groups: each answers null when it went through, else the reason. */
export interface GroupTools {
  readonly groups: ReadonlyArray<OrgGroup>;
  /** Puts these seats in a group, or in none with null, in one request. */
  readonly assign: (seatIds: ReadonlyArray<number>, groupId: number | null) => Outcome;
  /** Makes a group of that name and puts these seats in it. */
  readonly createAndAssign: (name: string, seatIds: ReadonlyArray<number>) => Outcome;
  readonly rename: (groupId: number, name: string) => Outcome;
  /** Opens the confirm for deleting a group. */
  readonly askRemove: (groupId: number) => void;
}

/** The delete confirm: the group waiting on it, and the way out of it. */
export interface GroupRemoval {
  readonly group: OrgGroup | null;
  /** How many seats the deletion ungroups. */
  readonly seatCount: number;
  readonly cancel: () => void;
  readonly confirm: () => Promise<string | null>;
}

export interface GroupEditing {
  readonly tools: GroupTools;
  /** One box per group that has a seat, round the seats where they are now (dragged ones too). */
  readonly boxes: ReadonlyArray<GroupBox>;
  readonly removal: GroupRemoval;
  readonly selectGroup: (groupId: number) => void;
}

const outcomeOf = async (write: () => Promise<unknown>): Promise<string | null> => {
  try {
    await write();
    return null;
  } catch (error) {
    return messageOf(error);
  }
};

const seatsText = (count: number): string => plural(count, 'seat');

/**
 * The group edits made from the side column and the group's name on the canvas. Groups are
 * cosmetic, so nothing is checked here beyond what the server says: its refusal (a duplicate or
 * empty name, an unknown seat or group) is the text the caller shows. Every answer is swapped into
 * the cached chart by the api hooks, with no refetch.
 */
export const useGroupActions = (core: EditorCore): GroupEditing => {
  const create = useCreateGroup();
  const rename = useRenameGroup();
  const remove = useDeleteGroup();
  const assign = useAssignGroup();
  const [asked, setAsked] = useState<number | null>(null);
  const { chart, drawing, seats, selection, select, notify, clearTransient } = core;
  const { groups } = chart;
  const boxes = useMemo(
    () =>
      groupBoxes(
        groups,
        drawing.seats.map((seat) => ({
          groupId: seats.get(seat.id)?.groupId ?? null,
          x: seat.x,
          y: seat.y,
        })),
      ),
    [groups, drawing.seats, seats],
  );
  // a group another tab deleted while the confirm was open closes it
  const removing = groups.find((group) => group.id === asked) ?? null;
  const seatCount = [...seats.values()].filter((seat) => seat.groupId === removing?.id).length;

  const assignSeats: GroupTools['assign'] = async (seatIds, groupId) => {
    const reason = await outcomeOf(async () =>
      assign.mutateAsync({ seatIds: [...seatIds], groupId }),
    );
    if (reason === null) {
      const target = groups.find((group) => group.id === groupId);
      notify(
        target === undefined
          ? `Took ${seatsText(seatIds.length)} out of their group.`
          : `Put ${seatsText(seatIds.length)} in ${target.name}.`,
      );
    }
    return reason;
  };

  const tools: GroupTools = {
    groups,
    assign: assignSeats,
    createAndAssign: async (name, seatIds) => {
      const made = await create.mutateAsync({ name }).then(
        (group) => ({ group }),
        (error: unknown) => ({ refusal: messageOf(error) }),
      );
      if ('refusal' in made) {
        return made.refusal;
      }
      const reason = await assignSeats(seatIds, made.group.id);
      return reason === null
        ? null
        : `The group ${made.group.name} was made, but its seats were not put in it: ${reason}. Pick it from the list to try again.`;
    },
    rename: async (groupId, name) =>
      outcomeOf(async () => rename.mutateAsync({ id: groupId, body: { name } })),
    askRemove: setAsked,
  };

  return {
    tools,
    boxes,
    selectGroup: (groupId) => {
      select({ kind: 'group', id: groupId });
      clearTransient();
    },
    removal: {
      group: removing,
      seatCount,
      cancel: () => setAsked(null),
      confirm: async () => {
        if (removing === null) {
          return null;
        }
        const reason = await outcomeOf(async () => remove.mutateAsync(removing.id));
        if (reason === null) {
          if (selection?.kind === 'group' && selection.id === removing.id) {
            select(null);
          }
          notify(
            `Deleted the ${removing.name} group. ${seatsText(seatCount)} ${seatCount === 1 ? 'is' : 'are'} ungrouped and stayed where ${seatCount === 1 ? 'it was' : 'they were'}.`,
          );
          setAsked(null);
        }
        return reason;
      },
    },
  };
};
