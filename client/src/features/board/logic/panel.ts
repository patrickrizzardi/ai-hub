import type { TaskView } from '@shared/validation/Board';

import { ApiError } from '../../library/api/http';
import { conflictOf } from '../api/conflict';

/** The field of the panel that is open for editing. */
export type EditKey = 'title' | 'agent' | 'project' | 'plan' | 'deps' | 'exit' | 'links';

/** An open editor, with the version of the card it was opened on: the version its save carries. */
export interface Edit {
  readonly key: EditKey;
  readonly base: number;
}

/** What the hub refused, in the shapes the panel answers differently. */
export type PanelError =
  | { readonly kind: 'start'; readonly message: string }
  | { readonly kind: 'loop'; readonly message: string }
  | { readonly kind: 'stale'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * Sorts a failed write into what the panel shows. A 409 whose fresh card is newer than the one the
 * write was made from is a stale edit; one at the same version is a refusal, and the message says
 * which: a start held back by a dependency, or a dependency list that would close a loop.
 */
export const classifyFailure = (error: unknown, sent: TaskView): PanelError => {
  const conflict = conflictOf(error);
  if (conflict !== null) {
    const newer = 'version' in conflict.current && conflict.current.version > sent.version;
    if (newer) {
      return { kind: 'stale', message: conflict.error };
    }
    if (conflict.error.startsWith('Waiting on')) {
      return { kind: 'start', message: conflict.error };
    }
    if (conflict.error.includes('wait on itself')) {
      return { kind: 'loop', message: conflict.error };
    }
    return { kind: 'failed', message: conflict.error };
  }
  return {
    kind: 'failed',
    message:
      error instanceof ApiError
        ? error.message
        : 'The hub could not be reached. Nothing was saved.',
  };
};
