import type {
  Decision,
  TaskFields,
  TaskStatus,
  TaskTrigger,
  TaskView,
} from '@shared/validation/Board';
import { useState } from 'react';

import { conflictOf } from '@/lib/failure';

import { useMoveTask, usePatchTask } from './api/queries';
import type { Edit, PanelError } from './logic/panel';
import { classifyFailure } from './logic/panel';

export interface MoveExtras {
  readonly reason?: string;
  readonly blockedBy?: 'lead' | 'patrick';
  readonly decision?: Decision;
  /** Shows the card in its new column before the hub answers; the answer, or the refusal, settles it. */
  readonly optimistic?: boolean;
}

export interface CardActions {
  /** True while a write is out. */
  readonly busy: boolean;
  /** How many writes have been accepted since the panel opened; the Saved mark flashes on each. */
  readonly saves: number;
  readonly error: PanelError | null;
  readonly clearError: () => void;
  /** Shows a refusal the page worked out itself, such as a dependency that would close a loop. */
  readonly report: (error: PanelError) => void;
  readonly edit: Edit | null;
  readonly openEdit: (key: Edit['key']) => void;
  readonly closeEdit: () => void;
  /** Moves the card; true when the hub accepted it. */
  readonly move: (to: TaskStatus, extras?: MoveExtras) => Promise<boolean>;
  /** Moves the card to Parked, then sets the trigger it asks for. */
  readonly park: (trigger: TaskTrigger) => Promise<boolean>;
  /** Changes fields of the card from `base`, the version the edit began on. */
  readonly patch: (fields: TaskFields, base?: number) => Promise<boolean>;
}

/**
 * The writes one open card makes, and what the panel shows about them: the refusal of the last
 * one, and which field is open for editing. Each write carries the version it was made from; a
 * refusal's fresh card is swapped into the board by the mutation, and what it means is kept in `error`.
 */
export const useCardActions = (task: TaskView): CardActions => {
  const moveTask = useMoveTask();
  const patchTask = usePatchTask();
  const [error, setError] = useState<PanelError | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [saves, setSaves] = useState(0);

  const attempt = async (write: () => Promise<unknown>, sent: TaskView): Promise<boolean> => {
    try {
      await write();
      setError(null);
      setSaves((count) => count + 1);
      return true;
    } catch (failure) {
      setError(classifyFailure(failure, sent));
      return false;
    }
  };

  return {
    busy: moveTask.isPending || patchTask.isPending,
    saves,
    error,
    clearError: () => setError(null),
    report: setError,
    edit,
    openEdit: (key) => {
      setError(null);
      setEdit({ key, base: task.version });
    },
    closeEdit: () => setEdit(null),
    move: async (to, extras = {}) => {
      const done = await attempt(async () => moveTask.mutateAsync({ task, to, ...extras }), task);
      if (done) {
        setEdit(null);
      }
      return done;
    },
    park: async (trigger) =>
      attempt(async () => {
        const parked = await moveTask.mutateAsync({ task, to: 'parked' });
        await patchTask.mutateAsync({ id: task.id, version: parked.version, fields: { trigger } });
      }, task),
    patch: async (fields, base = task.version) => {
      try {
        await patchTask.mutateAsync({ id: task.id, version: base, fields });
        setError(null);
        setSaves((count) => count + 1);
        return true;
      } catch (failure) {
        setError(classifyFailure(failure, { ...task, version: base }));
        const conflict = conflictOf(failure);
        if (conflict !== null && 'version' in conflict.current) {
          // a stale edit stays open on the fresh card, ready to be saved again over it
          const fresh = conflict.current.version;
          setEdit((open) => (open === null ? open : { ...open, base: fresh }));
        }
        return false;
      }
    },
  };
};
