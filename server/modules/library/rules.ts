import * as v from 'valibot';
import AgentRule from '../../database/models/AgentRule';
import Rule from '../../database/models/Rules';
import type { AgentSummary } from '../../../shared/validation/Agent';
import { RuleInputSchema } from '../../../shared/validation/Rule';
import { findAgentSummaries } from './agents';
import { LibraryError, nameTaken } from './errors';

/*
 * A user's rules: every way to read and write them. Every function takes the caller's userId and
 * filters on it, so a rule that belongs to someone else is a 'notFound', the same as one that does
 * not exist.
 *
 * saveRule and updateRule validate and normalize the input through the shared schema (markdown
 * whitespace, single-line name and description), so what lands in the database is what gets
 * injected, and return the row at once with its token counts null; the count worker
 * (countWorker.ts) fills them in. Invalid input throws valibot's ValiError; a name the user already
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

// The user's rules among these ids; an id that is not the user's is simply not returned.
export const findRulesByIds = async (userId: number, ids: Array<number>): Promise<Array<Rule>> =>
  ids.length === 0 ? [] : Rule.findAll({ where: { id: ids, userId } });

export const saveRule = async (userId: number, input: unknown): Promise<Rule> => {
  const fields = v.parse(RuleInputSchema, input);
  try {
    return await Rule.create({ ...fields, userId });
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
    return updated;
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

export const deleteRule = async (userId: number, id: number): Promise<void> => {
  const removed = await Rule.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such rule', 'notFound');
};

// The agents that use this rule, so a client can warn before a delete removes it from all of them.
export const findRuleAgents = async (userId: number, id: number): Promise<Array<AgentSummary>> => {
  await findRule(userId, id);
  const links = await AgentRule.findAll({ where: { ruleId: id, userId } });
  return findAgentSummaries(
    userId,
    links.map((link) => link.agentId),
  );
};
