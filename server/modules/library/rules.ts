import * as v from 'valibot';
import Rule from '../../database/models/Rules';
import { RuleInputSchema } from '../../../shared/validation/Rule';
import { LibraryError, nameTaken } from './errors';
import { measureSoon } from './tokenCounts';

/*
 * A user's rules: every way to read and write them. Every function takes the caller's userId and
 * filters on it, so a rule that belongs to someone else is a 'notFound', the same as one that does
 * not exist.
 *
 * saveRule and updateRule validate and normalize the input through the shared schema (markdown
 * whitespace, single-line name and description), so what lands in the database is what gets
 * injected, and return the row at once with its token counts null; they are measured in the
 * background (tokenCounts.ts). Invalid input throws valibot's ValiError; a name the user already
 * uses throws LibraryError ('conflict'). Deleting a rule also removes it from every agent that
 * used it (the agentRules link cascades).
 */

export const findAllRules = async (userId: number): Promise<Array<Rule>> =>
  Rule.findAll({ where: { userId }, order: [['name', 'ASC']] });

export const findRule = async (userId: number, id: number): Promise<Rule> => {
  const rule = await Rule.findOne({ where: { id, userId } });
  if (rule === null) throw new LibraryError('No such rule', 'notFound');
  return rule;
};

export const saveRule = async (userId: number, input: unknown): Promise<Rule> => {
  const fields = v.parse(RuleInputSchema, input);
  try {
    const created = await Rule.create({ ...fields, userId });
    measureSoon('rules', created.id);
    return created;
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

export const updateRule = async (userId: number, id: number, input: unknown): Promise<Rule> => {
  const fields = v.parse(RuleInputSchema, input);
  try {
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

export const deleteRule = async (userId: number, id: number): Promise<void> => {
  const removed = await Rule.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such rule', 'notFound');
};
