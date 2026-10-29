import * as v from 'valibot';
import AgentRunbook from '../../database/models/AgentRunbook';
import Runbook from '../../database/models/Runbook';
import type { AgentSummary } from '../../../shared/validation/Agent';
import { RunbookInputSchema } from '../../../shared/validation/Runbook';
import { findAgentSummaries } from './agents';
import { LibraryError, nameTaken } from './errors';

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

// The user's runbooks among these ids; an id that is not the user's is simply not returned.
export const findRunbooksByIds = async (
  userId: number,
  ids: Array<number>,
): Promise<Array<Runbook>> =>
  ids.length === 0 ? [] : Runbook.findAll({ where: { id: ids, userId } });

export const saveRunbook = async (userId: number, input: unknown): Promise<Runbook> => {
  const fields = v.parse(RunbookInputSchema, input);
  try {
    return await Runbook.create({ ...fields, userId });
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
    return updated;
  } catch (error) {
    throw nameTaken('runbook', error);
  }
};

export const deleteRunbook = async (userId: number, id: number): Promise<void> => {
  const removed = await Runbook.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such runbook', 'notFound');
};

// The agents that use this runbook, so a client can warn before a delete removes it from all of them.
export const findRunbookAgents = async (
  userId: number,
  id: number,
): Promise<Array<AgentSummary>> => {
  await findRunbook(userId, id);
  const links = await AgentRunbook.findAll({ where: { runbookId: id, userId } });
  return findAgentSummaries(
    userId,
    links.map((link) => link.agentId),
  );
};
