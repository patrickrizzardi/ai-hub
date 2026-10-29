import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Spinner } from './Spinner';
import { StatusDot } from './StatusDot';
import { Tooltip } from './Tooltip';

/**
 * Where an editor's changes stand. `saved` is everything written; `saving` a write in flight;
 * `unsaved` edits only in this page; `staged` bulk changes waiting for Review and save; `error` the
 * last save failed.
 */
export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'staged' | 'error';

const words: Record<SaveStatus, string> = {
  saved: 'Saved',
  saving: 'Saving',
  unsaved: 'Unsaved changes',
  staged: 'Staged · not saved',
  error: 'Not saved',
};

/** "Saved · token count updated 2s ago": a dot, the state, and one optional detail. */
export const SaveState = ({
  status,
  detail,
  tip,
}: {
  readonly status: SaveStatus;
  /** What follows the state, such as "token count updated 2s ago" or the error's message. */
  readonly detail?: string;
  /** Why the state matters, such as why bulk changes are staged rather than saved. */
  readonly tip?: string;
}): ReactElement => {
  const label = detail === undefined ? words[status] : `${words[status]} · ${detail}`;
  const mark =
    status === 'saving' ? (
      <Spinner size={12} label="Saving" />
    ) : (
      <StatusDot
        status={status === 'saved' ? 'ok' : 'warn'}
        label={words[status]}
        pulse={status === 'saved'}
      />
    );
  const state = (
    <span
      role="status"
      tabIndex={tip === undefined ? undefined : 0}
      className={cx(
        'flex flex-none items-center gap-2 text-label leading-none',
        status === 'error' ? 'text-crit' : 'text-dim',
      )}
    >
      {mark}
      {label}
    </span>
  );
  return tip === undefined ? state : <Tooltip content={tip}>{state}</Tooltip>;
};
