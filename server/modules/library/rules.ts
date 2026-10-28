import Rule from '../../database/models/Rules';
import { LibraryError } from './errors';

/*
 * Reading and deleting a user's rules. Every function takes the caller's userId and filters on it,
 * so a rule that belongs to someone else is a 'notFound', the same as one that does not exist.
 * Deleting a rule also removes it from every agent that used it (the agentRules link cascades).
 * Writing is saveRule (save.ts).
 */

export const listRules = async (userId: number): Promise<Array<Rule>> =>
  Rule.findAll({ where: { userId }, order: [['name', 'ASC']] });

export const findRule = async (userId: number, id: number): Promise<Rule> => {
  const rule = await Rule.findOne({ where: { id, userId } });
  if (rule === null) throw new LibraryError('No such rule', 'notFound');
  return rule;
};

export const deleteRule = async (userId: number, id: number): Promise<void> => {
  const removed = await Rule.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such rule', 'notFound');
};
