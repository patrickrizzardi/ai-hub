import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import type { SshUntil } from '../../../shared/validation/SshAccess';
import { HostAccessError } from './errors';

/*
 * The board card or plan an SSH grant or request lasts until (SshUntil kind task or plan; migration
 * 109). It must be the user's own: another user's card and one that does not exist are the same
 * 'notFound'. One that is done or cancelled is a 'conflict': the access would end at once, and the
 * database ends a grant with its card or plan for good, so it could never come back by reopening.
 * Called with the grant's transaction it locks the row (FOR SHARE), so a move to done that races the
 * grant waits for it and then ends it (the trigger of migration 109) instead of slipping past.
 */

export interface UntilTarget {
  // "card #12" or "plan #3", for a message
  label: string;
  title: string;
}

const FINISHED = ['done', 'cancelled'];

// O(1) queries. Throws HostAccessError 'notFound' or 'conflict'; answers null for an until that
// names no card or plan (hours, none).
export const findUntilTarget = async (
  userId: number,
  until: SshUntil,
  transaction?: Transaction,
): Promise<UntilTarget | null> => {
  if (until.kind !== 'task' && until.kind !== 'plan') return null;
  const [table, id, noun] =
    until.kind === 'task' ? ['tasks', until.taskId, 'card'] : ['boardPlans', until.planId, 'plan'];
  const [row] = await sequelize.query<{ title: string; status: string }>(
    `SELECT "title", "status" FROM "${table}" WHERE "id" = $1 AND "userId" = $2 ${
      transaction === undefined ? '' : 'FOR SHARE'
    }`,
    {
      bind: [id, userId],
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  if (row === undefined) {
    throw new HostAccessError(`No such ${noun}`, 'notFound');
  }
  const label = `${noun} #${id}`;
  if (FINISHED.includes(row.status)) {
    throw new HostAccessError(
      `The ${label} is already ${row.status}, so access until it is done or cancelled would end at once`,
      'conflict',
    );
  }
  return { label, title: row.title };
};
