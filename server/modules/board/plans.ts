import { Op, QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import Agent from '../../database/models/Agent';
import BoardPlan from '../../database/models/BoardPlan';
import type { BoardPlanAttributes } from '../../database/models/BoardPlan';
import Project from '../../database/models/Project';
import { PLAN_PROJECT_REQUIRED, renderPlanBody } from '../../../shared/validation/Board';
import type {
  BoardPlanCreate,
  BoardPlanPageView,
  BoardPlanUpdate,
  IntentReading,
  TaskStatus,
} from '../../../shared/validation/Board';
import { sequelize } from '../../database/models';
import { publishRowUpdated } from '../library/rowUpdated';
import { ownAgentIds } from '../org/verifiers';
import { BoardError } from './errors';
import { pageOfPlan, viewOfPlan } from './views';
import { defined } from './write';

/*
 * Board plans: a row (title, project, status, markdown body and the plan record's fields,
 * shared/validation/Board.ts) that groups cards. Every write is one transaction that checks what the
 * body names is the user's own (its project, its parent and superseded plans, the message a quoted
 * intent came from), renders `body` from the paragraphs when the plan has them, and, for an edit,
 * locks the row, checks `version` (409 with the current plan) and bumps it. It then publishes the
 * plan, without its body or record fields, as a rowUpdated `boardPlan` (a client refetches the plan
 * page, GET /plans/:id, when it shows one); the writer is answered with the page. An edit that moves
 * a plan into done or cancelled is told to the onPlanFinished listeners after the commit.
 *
 * The shapes and the pairings inside one body (a quoted intent with its message, style fields with
 * their style) are checked by the shared schemas before a write gets here.
 *
 * An agent's delete takes its id off every plan's own verifier list (dropPlanVerifier). A plan
 * written before that may still hold the ids of agents deleted since, so a page leaves out every
 * id that is not one of the user's agents now, and a client can send the list back unchanged.
 */

// The plan's page, its own verifier list holding only the user's agents as they are now.
export const pageOf = async (
  plan: BoardPlan,
  transaction?: Transaction,
): Promise<BoardPlanPageView> => {
  const page = pageOfPlan(plan);
  return page.verifierAgentIds === null
    ? page
    : {
        ...page,
        verifierAgentIds: await ownAgentIds(plan.userId, page.verifierAgentIds, transaction),
      };
};

// What a plan write sets: the owner's editable fields, and the planner's reading of the intent, which
// only the planning commit sets (BoardPlanUpdateSchema does not take it, so no request can).
export type PlanFields = Omit<BoardPlanUpdate, 'version'> & { intentReading?: IntentReading };

/*
 * Every plan belongs to one of the user's projects (migration 93): a create must name one, and an
 * edit may move the plan to another but never clear it. The shared schemas refuse a missing or null
 * projectId on the HTTP routes; this holds it for the planning module's writes, which come here
 * without them. `creating` is true for a create, where undefined is a missing project too.
 */
const assertProject = async (
  userId: number,
  projectId: number | null | undefined,
  { creating, transaction }: { creating: boolean; transaction: Transaction },
): Promise<void> => {
  if (projectId === undefined && !creating) return;
  if (projectId === undefined || projectId === null) {
    throw new BoardError(PLAN_PROJECT_REQUIRED, 'invalid');
  }
  if ((await Project.count({ where: { id: projectId, userId }, transaction })) === 0) {
    throw new BoardError(`Project ${projectId} does not exist`, 'invalid');
  }
};

type PlanLink = 'parentPlanId' | 'supersedesPlanId';

const LINK_NAMES: Record<PlanLink, string> = {
  parentPlanId: 'parent plan',
  supersedesPlanId: 'superseded plan',
};

/*
 * Refuses a link to a plan that is not the user's, or, for an existing plan, one whose chain along
 * the same link leads back to it (a plan its own grandparent). The database refuses a plan naming
 * itself; the chain is walked here, once per write that sets the link. The walk reads other plans'
 * links unlocked, so an edit that sets a link first takes lockPlanLinks (updatePlan).
 */
const assertLink = async (
  {
    userId,
    planId,
    transaction,
  }: { userId: number; planId: number | null; transaction: Transaction },
  link: PlanLink,
  target: number | null | undefined,
): Promise<void> => {
  if (target === undefined || target === null) return;
  if (target === planId) {
    throw new BoardError(`A plan cannot be its own ${LINK_NAMES[link]}`, 'invalid');
  }
  if ((await BoardPlan.count({ where: { id: target, userId }, transaction })) === 0) {
    throw new BoardError(`Plan ${target} does not exist`, 'invalid');
  }
  if (planId === null) return;
  const loop = await sequelize.query(
    `WITH RECURSIVE "chain" ("id") AS (
       SELECT CAST(:target AS BIGINT)
       UNION
       SELECT p."${link}" FROM "boardPlans" p JOIN "chain" c ON p."id" = c."id"
        WHERE p."userId" = :userId AND p."${link}" IS NOT NULL
     )
     SELECT 1 FROM "chain" WHERE "id" = :planId LIMIT 1`,
    { replacements: { userId, target, planId }, type: QueryTypes.SELECT, transaction },
  );
  if (loop.length > 0) {
    throw new BoardError(
      `Plan ${target} leads back to this plan through its own ${LINK_NAMES[link]}`,
      'invalid',
    );
  }
};

// A quoted intent's message must be a stored transcript entry in one of the user's own sessions.
const assertIntentMessage = async (
  userId: number,
  messageId: number | null | undefined,
  transaction: Transaction,
): Promise<void> => {
  if (messageId === undefined || messageId === null) return;
  const found = await sequelize.query(
    `SELECT 1 FROM "sessionMessages" m JOIN "sessions" s ON s."id" = m."sessionId"
      WHERE m."id" = :messageId AND s."userId" = :userId`,
    { replacements: { userId, messageId }, type: QueryTypes.SELECT, transaction },
  );
  if (found.length === 0) throw new BoardError(`Message ${messageId} does not exist`, 'invalid');
};

// A plan's allowed verifier list names only the user's own agents.
const assertAgents = async (
  userId: number,
  ids: ReadonlyArray<number> | null | undefined,
  transaction: Transaction,
): Promise<void> => {
  if (ids === undefined || ids === null || ids.length === 0) return;
  const found = await Agent.count({ where: { userId, id: [...ids] }, transaction });
  if (found !== ids.length) throw new BoardError('A verifier agent does not exist', 'invalid');
};

const assertReferences = async (
  userId: number,
  planId: number | null,
  input: PlanFields,
  transaction: Transaction,
): Promise<void> => {
  await assertProject(userId, input.projectId, { creating: planId === null, transaction });
  const write = { userId, planId, transaction };
  await assertLink(write, 'parentPlanId', input.parentPlanId);
  await assertLink(write, 'supersedesPlanId', input.supersedesPlanId);
  await assertIntentMessage(userId, input.intentMessageId, transaction);
  await assertAgents(userId, input.verifierAgentIds, transaction);
};

/*
 * The columns a write sets, from its body and the plan as it stands (undefined for a create): the
 * body rendered from the paragraphs the plan will have, the style fields cleared when the style
 * changes without new ones, and the quoted message cleared when the intent stops being quoted. A
 * body sent while the plan has paragraphs is refused rather than silently replaced by the rendered
 * one.
 */
const columnsOf = (
  input: PlanFields,
  current: BoardPlan | undefined,
): Partial<BoardPlanAttributes> => {
  const paragraphs =
    input.paragraphs === undefined ? (current?.paragraphs ?? null) : input.paragraphs;
  if (paragraphs !== null && input.body !== undefined) {
    throw new BoardError(
      'This plan has paragraphs, so its body is rendered from them: change the paragraphs, or set paragraphs to null to write the body by hand',
      'invalid',
    );
  }
  const styleChanged = input.style !== undefined && input.style !== (current?.style ?? null);
  // the shared schema pairs a message only with 'quoted', so any other source sent clears it
  const unquoted = input.intentSource !== undefined && input.intentSource !== 'quoted';
  return {
    ...defined(input),
    ...(paragraphs === null ? {} : { body: renderPlanBody(paragraphs) }),
    ...(styleChanged && input.styleFields === undefined ? { styleFields: null } : {}),
    ...(unquoted ? { intentMessageId: null } : {}),
  };
};

// Creates a plan inside the caller's transaction, after the checks of the file header; the caller
// publishes it once its transaction commits (publishPlan). The planning module's sessions create
// their plan row this way, in the session's own write.
export const insertPlan = async (
  transaction: Transaction,
  userId: number,
  input: BoardPlanCreate,
): Promise<BoardPlan> => {
  await assertReferences(userId, null, input, transaction);
  return BoardPlan.create(
    { ...columnsOf(input, undefined), userId, projectId: input.projectId, title: input.title },
    { transaction },
  );
};

// Tells the user's clients a plan changed, without its body or record fields.
export const publishPlan = (userId: number, plan: BoardPlan): void => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'boardPlan', row: viewOfPlan(plan) });
};

export const createPlan = async (
  userId: number,
  input: BoardPlanCreate,
): Promise<BoardPlanPageView> => {
  const plan = await sequelize.transaction(async (transaction) =>
    insertPlan(transaction, userId, input),
  );
  publishPlan(userId, plan);
  return pageOf(plan);
};

/*
 * Edits of one user that set a parent or superseded plan run one at a time: an advisory lock held to
 * the end of the transaction, as dependency edits do in tasks.ts, so two edits each fine alone (A's
 * parent B, B's parent A) cannot both pass a walk that misses the other's uncommitted link. It is
 * taken before the plan's row lock: taken after it, the second edit would hold its row while
 * waiting, and the first edit's key check on that row (its new parent) would wait on it, a
 * deadlock. A create takes none, since no plan can link to a plan that does not exist yet.
 */
const lockPlanLinks = async (
  userId: number,
  input: PlanFields,
  transaction: Transaction,
): Promise<void> => {
  const setsLink =
    (input.parentPlanId ?? null) !== null || (input.supersedesPlanId ?? null) !== null;
  if (!setsLink) return;
  await sequelize.query(`SELECT pg_advisory_xact_lock(hashtext('boardPlanLinks'), :userId)`, {
    replacements: { userId },
    type: QueryTypes.SELECT,
    transaction,
  });
};

/*
 * Writes `fields` onto the user's plan inside the caller's transaction: the link lock, the row lock,
 * the reference checks and the version bump of an edit. `version`, when given, must match the row
 * (409 with the current plan otherwise); the planning module writes its own plan row with none.
 * `check`, when given, sees the locked row after the version check and refuses by throwing (an
 * agent's edit keeps the intent this way, agentPlans.ts). Answers the plan and the status it had
 * before. The caller publishes the plan once its transaction commits.
 */
export const writePlan = async (
  transaction: Transaction,
  userId: number,
  id: number,
  {
    version,
    fields,
    check,
  }: { version?: number; fields: PlanFields; check?: (locked: BoardPlan) => void },
): Promise<{ plan: BoardPlan; from: TaskStatus }> => {
  await lockPlanLinks(userId, fields, transaction);
  const locked = await BoardPlan.findOne({
    where: { id, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (locked === null) throw new BoardError('Plan not found', 'notFound');
  if (version !== undefined && locked.version !== version) {
    throw new BoardError(
      'This plan changed since you loaded it',
      'conflict',
      await pageOf(locked, transaction),
    );
  }
  check?.(locked);
  await assertReferences(userId, id, fields, transaction);
  const from = locked.status;
  await locked.update(
    { ...columnsOf(fields, locked), version: locked.version + 1 },
    { transaction },
  );
  return { plan: locked, from };
};

// A plan an edit moved into done or cancelled, told once the edit has committed, with who moved it
// in the words a message says it ("the user", or "agent Lead #12" for archive_plan).
export interface FinishedPlan {
  id: number;
  title: string;
  status: TaskStatus;
  by: string;
}

type PlanFinishedListener = (userId: number, plan: FinishedPlan) => void;

const planFinishedListeners = new Set<PlanFinishedListener>();

// sessions/boardWake.ts wakes the sessions watching the plan; a listener's failure fails no edit.
export const onPlanFinished = (listener: PlanFinishedListener): void => {
  planFinishedListeners.add(listener);
};

const FINISHED: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];

export const tellFinished = (
  userId: number,
  plan: BoardPlan,
  from: TaskStatus,
  by = 'the user',
): void => {
  if (!FINISHED.includes(plan.status) || FINISHED.includes(from)) return;
  for (const listener of planFinishedListeners) {
    try {
      listener(userId, { id: plan.id, title: plan.title, status: plan.status, by });
    } catch (error) {
      console.error(`A plan listener failed for user ${userId}`, error);
    }
  }
};

// The owner's PATCH, and an agent's edit_plan with its `check` (writePlan).
export const updatePlan = async (
  userId: number,
  id: number,
  input: BoardPlanUpdate,
  check?: (locked: BoardPlan) => void,
): Promise<BoardPlanPageView> => {
  const { version, ...fields } = input;
  const { plan, from } = await sequelize.transaction(async (transaction) =>
    writePlan(transaction, userId, id, {
      version,
      fields,
      ...(check === undefined ? {} : { check }),
    }),
  );
  publishPlan(userId, plan);
  tellFinished(userId, plan, from);
  return pageOf(plan);
};

export const findPlan = async (userId: number, id: number): Promise<BoardPlanPageView> => {
  const plan = await BoardPlan.findOne({ where: { id, userId } });
  if (plan === null) throw new BoardError('Plan not found', 'notFound');
  return pageOf(plan);
};

/*
 * Takes a deleted agent's id off every one of the user's plans that lists it, inside the delete's
 * transaction: each such plan's version moves, and its row is published once the delete commits,
 * so a client showing the plan reads its page again.
 */
export const dropPlanVerifier = async (
  userId: number,
  agentId: number,
  transaction: Transaction,
): Promise<void> => {
  const plans = await BoardPlan.findAll({
    where: { userId, verifierAgentIds: { [Op.contains]: [agentId] } },
    order: [['id', 'ASC']],
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  for (const plan of plans) {
    await plan.update(
      {
        verifierAgentIds: (plan.verifierAgentIds ?? []).filter((id) => id !== agentId),
        version: plan.version + 1,
      },
      { transaction },
    );
  }
  if (plans.length === 0) return;
  transaction.afterCommit(() => {
    for (const plan of plans) publishPlan(userId, plan);
  });
};
