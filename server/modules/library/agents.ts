import * as v from 'valibot';
import type { BUILTIN_TOOL_NAMES } from '@anthropic-ai/claude-agent-sdk';
import Agent from '../../database/models/Agent';
import type { claudeTools } from '../../../shared/validation/Claude';
import { AgentInputSchema } from '../../../shared/validation/Agent';
import { LibraryError } from './errors';

/*
 * A user's agents: every way to read and write them, shaped like rules.ts (see there for how
 * ownership, validation and errors work). The definition and tools counts start null and are
 * nulled by the database when either changes; the count worker (countWorker.ts) fills them in.
 * Deleting an agent also removes its links to rules, runbooks and projects (the join tables
 * cascade). Agent names are not unique, so a save has no 'conflict' to report.
 */

// Compile-time only: every tool the hub offers must be a tool the SDK has, so an SDK rename or
// removal fails the build here instead of handing an agent a tool that does not exist.
type MustBeTrue<T extends true> = T;
export type EveryHubToolExistsInSdk = MustBeTrue<
  (typeof claudeTools)[number] extends (typeof BUILTIN_TOOL_NAMES)[number] ? true : false
>;

export const findAllAgents = async (userId: number): Promise<Array<Agent>> =>
  Agent.findAll({ where: { userId }, order: [['name', 'ASC']] });

export const findAgent = async (userId: number, id: number): Promise<Agent> => {
  const agent = await Agent.findOne({ where: { id, userId } });
  if (agent === null) throw new LibraryError('No such agent', 'notFound');
  return agent;
};

export const saveAgent = async (userId: number, input: unknown): Promise<Agent> => {
  const fields = v.parse(AgentInputSchema, input);
  return Agent.create({ ...fields, userId });
};

export const updateAgent = async (userId: number, id: number, input: unknown): Promise<Agent> => {
  const fields = v.parse(AgentInputSchema, input);
  const [count, [updated]] = await Agent.update(fields, {
    where: { id, userId },
    returning: true,
  });
  if (count === 0 || updated === undefined) throw new LibraryError('No such agent', 'notFound');
  return updated;
};

export const deleteAgent = async (userId: number, id: number): Promise<void> => {
  const removed = await Agent.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such agent', 'notFound');
};
