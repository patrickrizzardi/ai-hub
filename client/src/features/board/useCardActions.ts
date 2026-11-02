import type {
  Decision,
  TaskFields,
  TaskStatus,
  TaskTrigger,
  TaskView,
} from '@shared/validation/Board';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { inBackground } from '@/lib/background';
import { conflictOf } from '@/lib/failure';

import { boardKeys } from './api/cache';
import { useMoveTask, usePatchTask } from './api/queries';
import type { Edit, FailureScope, PanelError, PanelFailure } from './logic/panel';
import { classifyFailure } from './logic/panel';

export interface MoveExtras {
  readonly reason?: string;
  readonly blockedBy?: 'lead' | 'patrick';
  readonly decision?: Decision;
  /** Shows the card in its new column before the hub answers; the answer, or the refusal, settles it. */
  readonly optimistic?: boolean;
}

/** The controls a move can come from, which is where its refusal is shown. */
export type MoveScope = 'move' | 'blocked' | 'answer';

export interface CardActions {
  /** True while a write is out. */
  readonly busy: boolean;
  /** How many writes have been accepted since the panel opened; the Saved mark flashes on each. */
  readonly saves: number;
  /** The last refusal and the control it came from; one at a time. */
  readonly failure: PanelFailure | null;
  /** The refusal that belongs to `scope`, or null when the last one came from another control. */
  readonly failureAt: (scope: FailureScope) => PanelError | null;
  readonly clearFailure: () => void;
  /** Clears the refusal only if it came from `scope`: a fresh editor must not show an old one. */
  readonly clearFailureAt: (scope: FailureScope) => void;
  /** Shows a refusal the page worked out itself, such as a dependency that would close a loop. */
  readonly report: (scope: FailureScope, error: PanelError) => void;
  readonly edit: Edit | null;
  readonly openEdit: (key: Edit['key']) => void;
  readonly closeEdit: () => void;
  /** Moves the card; true when the hub accepted it. */
  readonly move: (to: TaskStatus, extras?: MoveExtras, scope?: MoveScope) => Promise<boolean>;
  /**
   * Moves the card to Parked, then sets the trigger it asks for: two writes. When the move lands
   * and the trigger does not, the card stays parked and the refusal is about the trigger alone.
   */
  readonly park: (trigger: TaskTrigger) => Promise<boolean>;
  /** Changes fields of the card from `base`, the version the edit began on. */
  readonly patch: (scope: FailureScope, fields: TaskFields, base?: number) => Promise<boolean>;
}

/**
 * The writes one open card makes, and what the panel shows about them: the refusal of the last
 * one and the control it came from, and which field is open for editing. Each write carries the
 * version it was made from; a refusal's fresh card is swapped into the board by the mutation, and
 * what it means is kept in `failure`.
 */
export const useCardActions = (task: TaskView): CardActions => {
  const moveTask = useMoveTask();
  const patchTask = usePatchTask();
  const [failure, setFailure] = useState<PanelFailure | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [saves, setSaves] = useState(0);
  const client = useQueryClient();

  /** Shows a refusal; a write that may have been applied anyway makes the board read again. */
  const fail = (scope: FailureScope, thrown: unknown, sent: TaskView): PanelError => {
    const error = classifyFailure(thrown, sent);
    setFailure({ scope, error });
    if (error.kind === 'failed' && error.unconfirmed) {
      inBackground(client.invalidateQueries({ queryKey: boardKeys.boards }));
    }
    return error;
  };

  const accepted = (): void => {
    setFailure(null);
    setSaves((count) => count + 1);
  };

  return {
    busy: moveTask.isPending || patchTask.isPending,
    saves,
    failure,
    failureAt: (scope) => (failure?.scope === scope ? failure.error : null),
    clearFailure: () => setFailure(null),
    clearFailureAt: (scope) => setFailure((held) => (held?.scope === scope ? null : held)),
    report: (scope, error) => setFailure({ scope, error }),
    edit,
    openEdit: (key) => {
      setFailure((held) => (held?.scope === key ? null : held));
      setEdit({ key, base: task.version });
    },
    closeEdit: () => setEdit(null),
    move: async (to, extras = {}, scope = 'move') => {
      try {
        await moveTask.mutateAsync({ task, to, ...extras });
      } catch (thrown) {
        fail(scope, thrown, task);
        return false;
      }
      accepted();
      setEdit(null);
      return true;
    },
    park: async (trigger) => {
      const parked = await moveTask.mutateAsync({ task, to: 'parked' }).catch((thrown: unknown) => {
        fail('park', thrown, task);
        return null;
      });
      if (parked === null) {
        return false;
      }
      const triggered = await patchTask
        .mutateAsync({ id: task.id, version: parked.version, fields: { trigger } })
        .then(
          () => true,
          (thrown: unknown) => {
            // the card is parked now: the refusal is judged against the row the move answered with
            fail('park', thrown, parked);
            return false;
          },
        );
      if (triggered) {
        accepted();
      }
      return triggered;
    },
    patch: async (scope, fields, base = task.version) => {
      try {
        await patchTask.mutateAsync({ id: task.id, version: base, fields });
      } catch (thrown) {
        fail(scope, thrown, { ...task, version: base });
        const conflict = conflictOf(thrown);
        if (conflict !== null && 'version' in conflict.current) {
          // a stale edit stays open on the fresh card, ready to be saved again over it
          const fresh = conflict.current.version;
          setEdit((open) => (open === null ? open : { ...open, base: fresh }));
        }
        return false;
      }
      accepted();
      return true;
    },
  };
};
