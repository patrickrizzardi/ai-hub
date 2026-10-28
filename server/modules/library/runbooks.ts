import * as v from 'valibot';
import Runbook from '../../database/models/Runbook';
import { RunbookInputSchema } from '../../../shared/validation/Runbook';
import { LibraryError, nameTaken } from './errors';
import { measureSoon } from './tokenCounts';

/*
 * A user's runbooks: every way to read and write them, shaped exactly like rules.ts (see there for
 * how ownership, validation, token counts and errors work). Deleting a runbook also removes it
 * from every agent that used it (the agentRunbooks link cascades).
 */

export const findAllRunbooks = async (userId: number): Promise<Array<Runbook>> =>
  Runbook.findAll({ where: { userId }, order: [['name', 'ASC']] });

export const findRunbook = async (userId: number, id: number): Promise<Runbook> => {
  const runbook = await Runbook.findOne({ where: { id, userId } });
  if (runbook === null) throw new LibraryError('No such runbook', 'notFound');
  return runbook;
};

export const saveRunbook = async (userId: number, input: unknown): Promise<Runbook> => {
  const fields = v.parse(RunbookInputSchema, input);
  try {
    const created = await Runbook.create({ ...fields, userId });
    measureSoon('runbooks', created.id);
    return created;
  } catch (error) {
    throw nameTaken('runbook', error);
  }
};

export const updateRunbook = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<Runbook> => {
  const fields = v.parse(RunbookInputSchema, input);
  try {
    const [count, [updated]] = await Runbook.update(fields, {
      where: { id, userId },
      returning: true,
    });
    if (count === 0 || updated === undefined) {
      throw new LibraryError('No such runbook', 'notFound');
    }
    measureSoon('runbooks', id);
    return updated;
  } catch (error) {
    throw nameTaken('runbook', error);
  }
};

export const deleteRunbook = async (userId: number, id: number): Promise<void> => {
  const removed = await Runbook.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such runbook', 'notFound');
};
