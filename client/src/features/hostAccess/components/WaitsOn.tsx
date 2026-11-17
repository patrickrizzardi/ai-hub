import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { StatusPill } from '../../board/components/Atoms';
import { useBoard } from '../../board/api/queries';
import { planProgress } from '../logic/timerChoice';
import type { WaitsUntil } from '../logic/until';

const refLook = 'text-acc underline decoration-acc-dash underline-offset-2';

/**
 * What a grant that ends with a card or plan waits on: "waits on card #412 Rotate staging certs" with
 * the card's status, or "waits on plan #334 Server access · 3 of 7 cards done". The title and status
 * come from the board the client already reads; until it has loaded, or when the row is not in it, the
 * number alone is shown. The hub ends the grant, so this only says what it waits for.
 */
export const WaitsOn = ({ until }: { readonly until: WaitsUntil }): ReactElement => {
  const board = useBoard({ kind: 'all' }).data;
  const textLook = 'inline-flex flex-wrap items-center gap-1.5 font-mono text-meta text-dim';
  if (until.kind === 'task') {
    const card = board?.tasks.find((task) => task.id === until.taskId);
    return (
      <span className={textLook}>
        waits on{' '}
        <Link to={`/board?card=${until.taskId}`} className={refLook}>
          card #{until.taskId}
          {card === undefined ? '' : ` ${card.title}`}
        </Link>
        {card === undefined ? null : <StatusPill status={card.status} />}
      </span>
    );
  }
  const plan = board?.plans.find((candidate) => candidate.id === until.planId);
  const progress = board === undefined ? null : planProgress(board, until.planId);
  return (
    <span className={textLook}>
      waits on{' '}
      <span className="text-acc">
        plan #{until.planId}
        {plan === undefined ? '' : ` ${plan.title}`}
      </span>
      {progress === null || progress.total === 0
        ? null
        : `· ${progress.done} of ${progress.total} cards done`}
    </span>
  );
};
