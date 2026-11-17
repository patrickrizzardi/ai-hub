import type { ReactElement } from 'react';

import type { SshUntil } from '@shared/validation/SshAccess';

import { choiceOf, untilOf } from '../logic/timerChoice';
import { TimerPicker } from './TimerPicker';

const linkLook =
  'cursor-pointer border-0 bg-transparent p-0 text-small text-acc underline decoration-acc-dash underline-offset-2';

/**
 * "Edit" beside the timer of a request waiting on the owner: opens the Tools tab's timer picker on
 * the timer shown, and "Back to what was asked" once it was changed. The hub still checks the edit
 * when the request is approved (400 for a bad timer, 404 and 409 for a card or plan that is not the
 * owner's or is already done), and its answer shows where Approve is.
 */
export const EditTimer = ({
  until,
  edited,
  now,
  onEdit,
  onRestore,
}: {
  readonly until: SshUntil;
  readonly edited: boolean;
  readonly now: number;
  readonly onEdit: (until: SshUntil) => void;
  readonly onRestore: () => void;
}): ReactElement => (
  <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
    <TimerPicker
      asLink
      trigger="Edit"
      choice={choiceOf(until)}
      granted={false}
      pending={false}
      now={now}
      onApply={(choice) => {
        const next = untilOf(choice);
        if (next !== null) {
          onEdit(next);
        }
      }}
    />
    {edited ? (
      <button type="button" className={linkLook} onClick={onRestore}>
        Back to what was asked
      </button>
    ) : null}
  </span>
);
