import { UniqueConstraintError } from 'sequelize';
import * as v from 'valibot';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import { RuleInputSchema } from '../../../shared/types/Rule';
import { RunbookInputSchema } from '../../../shared/types/Runbook';
import { LibraryError } from './errors';
import { measureSoon } from './tokenCounts';

/*
 * The one way a user's rule or runbook is written. The input is validated and normalized by its
 * schema (markdown whitespace, single-line name and description), so what lands in the database is
 * what gets injected. The row is returned at once with its token counts null; they are measured in
 * the background (tokenCounts.ts).
 *
 * Invalid input throws valibot's ValiError. A name the user already uses throws LibraryError
 * ('conflict'), whose message is safe to show; so does an update of a row that is not the
 * caller's, which is indistinguishable from one that does not exist ('notFound').
 */

const nameTaken = (kind: string, error: unknown): unknown =>
  error instanceof UniqueConstraintError
    ? new LibraryError(`You already have a ${kind} with that name`, 'conflict')
    : error;

export const saveRule = async (userId: number, input: unknown, id?: number): Promise<Rule> => {
  const fields = v.parse(RuleInputSchema, input);
  try {
    if (id === undefined) {
      const created = await Rule.create({ ...fields, userId });
      measureSoon('rules', created.id);
      return created;
    }
    const [count, [updated]] = await Rule.update(fields, {
      where: { id, userId },
      returning: true,
    });
    if (count === 0 || updated === undefined) throw new LibraryError('No such rule', 'notFound');
    measureSoon('rules', id);
    return updated;
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

export const saveRunbook = async (
  userId: number,
  input: unknown,
  id?: number,
): Promise<Runbook> => {
  const fields = v.parse(RunbookInputSchema, input);
  try {
    if (id === undefined) {
      const created = await Runbook.create({ ...fields, userId });
      measureSoon('runbooks', created.id);
      return created;
    }
    const [count, [updated]] = await Runbook.update(fields, {
      where: { id, userId },
      returning: true,
    });
    if (count === 0 || updated === undefined) throw new LibraryError('No such runbook', 'notFound');
    measureSoon('runbooks', id);
    return updated;
  } catch (error) {
    throw nameTaken('runbook', error);
  }
};
