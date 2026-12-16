import { Op } from 'sequelize';
import type { WhereOptions } from 'sequelize';
import type { AgentView } from '../../../../shared/validation/Agent';
import Project from '../../../database/models/Project';
import Rule from '../../../database/models/Rules';
import AgentRole from '../../../database/models/AgentRole';
import AgentRunbook from '../../../database/models/AgentRunbook';
import AgentRunbookExclusion from '../../../database/models/AgentRunbookExclusion';
import Runbook from '../../../database/models/Runbook';
import type { NoteAttributes } from '../../../../shared/validation/Note';
import {
  effectiveRuleIds,
  effectiveRunbookIds,
  effectiveRunbookIdsFor,
  reachesSession,
} from '../../library/agentLibrary';
import { findAudienceNotes, findAudienceNotesForAgents } from '../../notes/audience';
import { attempt, succeed, unwrapNote } from '../../notes/errors';
import type { NoteResult } from '../../notes/errors';
import { isRelevanceRule } from './relevanceRules';

/*
 * The runbooks and rules a session's context is made from, as its agent's owner's own rows: what
 * the agent has attached (by hand plus what its roles bring in, minus what it excludes,
 * library/agentLibrary.ts) and, when the session is in a project, that project's own items,
 * decided item by item by reachesSession. `projectId` is the session's project, null for a session
 * with no project and for anything that is not a session (an agent's own breakdown): every caller
 * names it, so none can forget the project's items or hand them to another project's session.
 *
 * Neither read throws: a failed one is answered as a NoteResult (notes/errors.ts) whose 'failed'
 * refusal holds the database's own error in `cause`, for the caller to log and to surface, never
 * to turn into an empty list (a prompt built without its notes would silently drop them).
 *
 * The always-on notes of the session's audience come with them (loadAudienceNotes), read for the
 * session's own agent, owner and project: a caller passes those from the session's stored record
 * and never from anything a model or tool supplied.
 *
 * A turn (sessions/runOptions.ts), the library note (sessions/libraryDelivery.ts), the relevance
 * picker (sessions/dispatch.ts) and the context breakdown (contextBreakdown.ts) all load through
 * here, so they start from the same rows. One query per kind (the notes' audience is one query).
 */

type Rows<Row> = Promise<Array<Row>>;

// What every library row has that decides whether it reaches a session.
type ReachWhere = WhereOptions<{ id: number; userId: number; projectId: number | null }>;

// The rows of one kind that reach the session, from the ids its agent has attached.
const reaching = async <Row extends { id: number; projectId: number | null }>(
  find: (where: ReachWhere) => Rows<Row>,
  userId: number,
  attachedIds: Array<number>,
  projectId: number | null,
): Rows<Row> => {
  if (attachedIds.length === 0 && projectId === null) return [];
  const rows = await find({
    userId,
    [Op.or]: [
      ...(attachedIds.length === 0 ? [] : [{ id: attachedIds }]),
      ...(projectId === null ? [] : [{ projectId }]),
    ],
  });
  const attached = new Set(attachedIds);
  return rows.filter((row) => reachesSession(row.projectId, attached.has(row.id), projectId));
};

const findRules = async (where: ReachWhere): Rows<Rule> => Rule.findAll({ where });
const findRunbooks = async (where: ReachWhere): Rows<Runbook> => Runbook.findAll({ where });

const groupByAgent = <Link extends { agentId: number }>(
  links: Array<Link>,
): Map<number, Array<Link>> => {
  const grouped = new Map<number, Array<Link>>();
  for (const link of links) grouped.set(link.agentId, [...(grouped.get(link.agentId) ?? []), link]);
  return grouped;
};

/*
 * Whether any runbook reaches a session of each of these agents in this project (null for none):
 * the test behind the automatic read_runbook grant (org/reach.ts grantedHubTools). It reads the
 * same rows loadContextRows does, through the same `reaching` rule, so the grant and the runbook
 * list cannot disagree. Three queries for the agents' links, one for the roles' runbooks, one for
 * the runbooks, none of their text, however many agents there are.
 */
export const receivesRunbookFor = async (
  userId: number,
  agentIds: Array<number>,
  projectId: number | null,
): Promise<Map<number, boolean>> => {
  const linked = { where: { agentId: agentIds } };
  const [roles, byHand, excluded] = await Promise.all([
    AgentRole.findAll(linked),
    AgentRunbook.findAll(linked),
    AgentRunbookExclusion.findAll(linked),
  ]);
  const rolesOf = groupByAgent(roles);
  const byHandOf = groupByAgent(byHand);
  const excludedOf = groupByAgent(excluded);
  const attachedIds = await effectiveRunbookIdsFor(
    userId,
    agentIds.map((agentId) => ({
      id: agentId,
      roleIds: (rolesOf.get(agentId) ?? []).map((link) => link.roleId),
      runbookIds: (byHandOf.get(agentId) ?? []).map((link) => link.runbookId),
      excludedRunbookIds: (excludedOf.get(agentId) ?? []).map((link) => link.runbookId),
    })),
  );
  const everyAttachedId = [...new Set([...attachedIds.values()].flat())];
  const reached = await reaching(
    async (where) => Runbook.findAll({ where, attributes: ['id', 'projectId'] }),
    userId,
    everyAttachedId,
    projectId,
  );
  return new Map(
    agentIds.map((agentId) => {
      const attached = new Set(attachedIds.get(agentId) ?? []);
      return [
        agentId,
        reached.some((row) => reachesSession(row.projectId, attached.has(row.id), projectId)),
      ];
    }),
  );
};

// The ALWAYS notes in the audience of one agent's session (notes/audience.ts), oldest first, or
// the refusal of a failed read, as the notes module answers it.
export const loadAudienceNotes = async (
  agent: Pick<AgentView, 'id' | 'userId'>,
  projectId: number | null,
): Promise<NoteResult<Array<NoteAttributes>>> =>
  findAudienceNotes({ userId: agent.userId, agentId: agent.id, projectId }, { trigger: 'ALWAYS' });

// loadAudienceNotes for each of these agents of one user, read in two queries however many there
// are; the refusal of a failed read is one for all of them.
export const loadAudienceNotesFor = async (
  userId: number,
  agentIds: Array<number>,
  projectId: number | null,
): Promise<NoteResult<Map<number, Array<NoteAttributes>>>> =>
  findAudienceNotesForAgents({ userId, agentIds, projectId }, { trigger: 'ALWAYS' });

// The RELEVANCE notes in the audience of one agent's session, for the relevance picker
// (sessions/relevance.ts): the same audience as the always-on notes, so a note outside it is never
// offered. The agent and the project come from the session, never from a message. A failed read is
// thrown as the database's own error, as loadRelevanceRules' is.
export const loadRelevanceNotes = async (
  agent: Pick<AgentView, 'id' | 'userId'>,
  projectId: number | null,
): Promise<Array<NoteAttributes>> =>
  unwrapNote(
    await findAudienceNotes(
      { userId: agent.userId, agentId: agent.id, projectId },
      { trigger: 'RELEVANCE' },
    ),
  );

export const loadRelevanceProjectName = async (
  userId: number,
  projectId: number | null,
): Promise<string | null> => {
  if (projectId === null) return null;
  const project = await Project.findOne({ where: { id: projectId, userId }, attributes: ['name'] });
  if (project === null) throw new Error(`Project ${projectId} of the session no longer exists`);
  return project.name;
};

export interface ContextRows {
  runbooks: Array<Runbook>;
  rules: Array<Rule>;
  notes: Array<NoteAttributes>;
}

export const loadContextRows = async (
  agent: Pick<
    AgentView,
    | 'id'
    | 'userId'
    | 'roleIds'
    | 'runbookIds'
    | 'ruleIds'
    | 'excludedRuleIds'
    | 'excludedRunbookIds'
  >,
  projectId: number | null,
): Promise<NoteResult<ContextRows>> => {
  const [library, notes] = await Promise.all([
    attempt(async () =>
      Promise.all([
        effectiveRunbookIds(agent).then(async (ids) =>
          reaching(findRunbooks, agent.userId, ids, projectId),
        ),
        effectiveRuleIds(agent).then(async (ids) =>
          reaching(findRules, agent.userId, ids, projectId),
        ),
      ]),
    ),
    loadAudienceNotes(agent, projectId),
  ]);
  if (!library.ok) return library;
  if (!notes.ok) return notes;
  const [runbooks, rules] = library.value;
  return succeed({ runbooks, rules, notes: notes.value });
};

// The session's RELEVANCE rules alone, in one query, as its agent's owner's own rows: what the
// relevance picker is shown for a message (sessions/relevance.ts), without loading the rest of the
// context.
export const loadRelevanceRules = async (
  agent: Pick<AgentView, 'userId' | 'roleIds' | 'ruleIds' | 'excludedRuleIds'>,
  projectId: number | null,
): Promise<Array<Rule>> =>
  (await reaching(findRules, agent.userId, await effectiveRuleIds(agent), projectId)).filter(
    isRelevanceRule,
  );
