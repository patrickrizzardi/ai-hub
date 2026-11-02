import type { TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';

import type { FailureScope } from '../logic/panel';
import { noticeFor } from '../logic/panel';
import type { CardActions } from '../useCardActions';
import type { BoardData } from './BoardContext';
import { Alert } from './Controls';

/**
 * The refusal of the last write, shown only at the control that sent it (`scope`), so it is next to
 * what the person was doing and never off-screen at the top of a long panel.
 */
export const Failure = ({
  scope,
  task,
  data,
  actions,
  now,
}: {
  readonly scope: FailureScope;
  readonly task: TaskView;
  readonly data: BoardData;
  readonly actions: CardActions;
  /** What the card holds now for the field this control edits, shown when a save was stale. */
  readonly now?: string;
}): ReactElement | null => {
  const error = actions.failureAt(scope);
  if (error === null) {
    return null;
  }
  const notice = noticeFor({ scope, error }, task, data.cards, data.gate);
  return (
    <Alert
      tone={notice.tone}
      icon={<Icon name="warn" size={15} />}
      actions={
        <>
          {notice.editsDependencies ? (
            <Button size="sm" variant="secondary" onClick={() => actions.openEdit('deps')}>
              Edit dependencies
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={actions.clearFailure}>
            Dismiss
          </Button>
        </>
      }
    >
      {notice.title === '' ? null : <b className="font-semibold">{notice.title}</b>}
      {notice.title === '' || notice.body === '' ? null : ' '}
      {notice.body}
      {error.kind === 'stale' && now !== undefined ? (
        <span className="mt-1 block">
          Now: <b className="font-semibold">{now}</b>
        </span>
      ) : null}
    </Alert>
  );
};
