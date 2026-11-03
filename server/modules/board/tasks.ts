import type { Transaction } from 'sequelize';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import AgentProject from '../../database/models/AgentProject';
import BoardPlan from '../../database/models/BoardPlan';
import Project from '../../database/models/Project';
import Task from '../../database/models/Task';
import type { TaskAttributes } from '../../database/models/Task';
import TaskDependency from '../../database/models/TaskDependency';
import TaskEvent from '../../database/models/TaskEvent';
import type {
  TaskCreate,
  TaskFields,
  TaskTodoView,
  TaskTrigger,
  TaskUpdate,
  TaskView,
} from '../../../shared/validation/Board';
import { hubSettings } from '../settings/hubSettings';
import { assertMayGate, hasChecks, noteRisk, replaceChecks } from './checks';
import { BoardError } from './errors';
import { assertMayAssign, assertMayDepend, assertMayEdit } from './permission';
import type { MoveActor } from './permission';
import { applyTodoChanges, publishTodos } from './todos';
import type { TodoChanges } from './todos';
import { assertFileTriggerRoom, prepareFileTrigger } from './triggers';
import type { PreparedFileTrigger } from './triggers';
import { viewOfTask } from './views';
import { assertSees } from './visibility';
import {
  assertVersion,
  defined,
  fireTrigger,
  inBoardTransaction,
  lockTask,
  queueIfReady,
  taskConflict,
} from './write';
import type { Write } from './write';

/*
 * Creating a card and editing its fields (status changes are moves.ts). Both run in the board's
 * write transaction (write.ts). A body that names a project, plan, agent or card that is not the
 * user's answers 400 before anything is written; the composite keys of migration 52 would refuse
 * it too, but with a message that is not for a user. A card with acceptance checks, assigned to an
 * agent and in a project, is refused, 400, unless the project is attached to that agent (its
 * projectIds), checked whenever a write sets its project, its assignee or its checks: the hub runs
 * a card's checks in its project, and only in one its assignee may work in.
 *
 * Dependencies: `dependsOn` replaces the card's whole list. A list that makes the card wait,
 * directly or through other cards, on itself answers 409 with the card. Dependency edits of one
 * user run one at a time (an advisory lock), so two edits that are each fine alone cannot together
 * make a cycle.
 *
 * A trigger can be set only while the card is parked; null clears it. A cardDone trigger names
 * another of the user's cards. A date trigger holds its time; a fileChange trigger holds its path
 * and the sha the project workspace's main pointed at as it was set, and needs the card in a project
 * whose workspace is ready, the project this same write sets included. That sha is read before the
 * write's transaction opens (triggers.ts prepareFileTrigger), so no git process runs under the
 * card's lock; the write refuses with 409 when the card's project changed in between, and with 400
 * when the project already holds its cap of waiting file triggers. A cardDone trigger whose card is done, or a date trigger whose time has
 * passed, fires as it is set (write.ts fireTrigger). A card holding an unfired fileChange trigger refuses a
 * projectId change that does not also set or clear the trigger, since the since-sha belongs to the
 * old project's workspace.
 */

type Count = (options: {
  where: { id: number; userId: number };
  transaction: Transaction;
}) => Promise<number>;

const ownedBy = async (write: Write, count: Count, id: number, label: string): Promise<void> => {
  const found = await count({
    where: { id, userId: write.userId },
    transaction: write.transaction,
  });
  if (found === 0) throw new BoardError(`${label} ${id} does not exist`, 'invalid');
};

/*
 * A card written to a plan (created on it, or edited to name it) takes a key-share lock on the
 * plan's row, held to the end of the write. A planning session's abandon takes the same row FOR
 * UPDATE before it counts the cards on the plan (planning/abandon.ts), so the two never overlap: a
 * card whose write came first is committed, and counted, before the abandon looks; one that comes
 * after waits for the abandon and lands on a plan that is already cancelled, as any later card
 * could. Card writes do not wait on each other, since key-share locks agree. The lock is taken after
 * the card's own row lock (an edit locks its card first, write.ts lockTask), the order abandon
 * takes them in, so neither waits on the other's row. It also checks the plan is the user's.
 */
const lockPlanForCard = async (write: Write, planId: number): Promise<void> => {
  const plan = await BoardPlan.findOne({
    attributes: ['id'],
    where: { id: planId, userId: write.userId },
    transaction: write.transaction,
    lock: write.transaction.LOCK.KEY_SHARE,
  });
  if (plan === null) throw new BoardError(`Plan ${planId} does not exist`, 'invalid');
};

// A card as an edit finds it, and whether it has acceptance checks once the edit is written.
interface Current {
  projectId: number | null;
  assignedAgentId: number | null;
  checked: boolean;
}

// The project and the assignee a card with checks has after a write that sets either of them or
// its checks must be an attached pair (see the header). A new card has no checks yet.
const assertAttached = async (
  write: Write,
  refs: {
    projectId?: number | null | undefined;
    assignedAgentId?: number | null | undefined;
    checks?: ReadonlyArray<unknown> | undefined;
  },
  current: Current | null,
): Promise<void> => {
  if (current?.checked !== true) return;
  if (refs.projectId === undefined && refs.assignedAgentId === undefined && !refs.checks) return;
  const projectId = refs.projectId === undefined ? current.projectId : refs.projectId;
  const agentId =
    refs.assignedAgentId === undefined ? current.assignedAgentId : refs.assignedAgentId;
  if (projectId === null || agentId === null) return;
  const linked = await AgentProject.count({
    where: { agentId, projectId, userId: write.userId },
    transaction: write.transaction,
  });
  if (linked === 0) {
    throw new BoardError(
      `Agent ${agentId}, the card's assignee, is not attached to project ${projectId}: a card with acceptance checks goes only in one of its assignee's projects (the agent's projectIds), since the hub runs its checks there`,
      'invalid',
    );
  }
};

const assertRefs = async (
  write: Write,
  refs: {
    projectId?: number | null | undefined;
    planId?: number | null | undefined;
    assignedAgentId?: number | null | undefined;
    checks?: ReadonlyArray<unknown> | undefined;
  },
  current: Current | null,
): Promise<void> => {
  if (refs.projectId !== undefined && refs.projectId !== null) {
    await ownedBy(write, async (o) => Project.count(o), refs.projectId, 'Project');
  }
  if (refs.planId !== undefined && refs.planId !== null) await lockPlanForCard(write, refs.planId);
  if (refs.assignedAgentId !== undefined && refs.assignedAgentId !== null) {
    await ownedBy(write, async (o) => Agent.count(o), refs.assignedAgentId, 'Agent');
  }
  await assertAttached(write, refs, current);
};

const lockDependencyEdits = async (write: Write): Promise<void> => {
  await sequelize.query(`SELECT pg_advisory_xact_lock(hashtext('taskDependencies'), :userId)`, {
    replacements: { userId: write.userId },
    type: QueryTypes.SELECT,
    transaction: write.transaction,
  });
};

// Whether `taskId` is reachable by following "depends on" from any of `from`.
const reaches = async (
  write: Write,
  from: ReadonlyArray<number>,
  taskId: number,
): Promise<boolean> => {
  const seen = new Set<number>(from);
  let frontier = [...seen];
  while (frontier.length > 0) {
    if (frontier.includes(taskId)) return true;
    const next = await TaskDependency.findAll({
      where: { userId: write.userId, taskId: { [Op.in]: frontier } },
      transaction: write.transaction,
    });
    frontier = [];
    for (const { dependsOnId } of next) {
      if (seen.has(dependsOnId)) continue;
      seen.add(dependsOnId);
      frontier.push(dependsOnId);
    }
  }
  return false;
};

// Replaces the card's dependencies with `dependsOn` after the checks above.
const setDependencies = async (
  write: Write,
  task: Task,
  dependsOn: ReadonlyArray<number>,
): Promise<void> => {
  const ids = [...new Set(dependsOn)];
  await lockDependencyEdits(write);
  if (ids.length > 0) {
    const found = await Task.count({
      where: { userId: write.userId, id: { [Op.in]: ids } },
      transaction: write.transaction,
    });
    if (found !== ids.length) {
      throw new BoardError('dependsOn names a card that does not exist', 'invalid');
    }
  }
  if (ids.includes(task.id) || (await reaches(write, ids, task.id))) {
    throw await taskConflict(write, task, 'Those dependencies would make the card wait on itself');
  }
  await TaskDependency.destroy({
    where: { userId: write.userId, taskId: task.id },
    transaction: write.transaction,
  });
  await TaskDependency.bulkCreate(
    ids.map((dependsOnId) => ({ taskId: task.id, dependsOnId, userId: write.userId })),
    { transaction: write.transaction },
  );
};

/*
 * Sets the dependencies of a card a plan commits (planning/), inside the caller's write, with the
 * existence and cycle checks and no agent's sight, since they are cards that same write made before
 * any sight read could see them. The card, in the backlog, is marked to be queued by the hub once
 * they all reach the dependency gate (queueWhenReady, write.ts applySideEffects).
 */
export const linkPlannedTask = async (
  write: Write,
  task: Task,
  dependsOn: ReadonlyArray<number>,
): Promise<void> => {
  if (task.status !== 'backlog') throw new Error(`Planned card ${task.id} is not in the backlog`);
  await setDependencies(write, task, dependsOn);
  if (dependsOn.length > 0) {
    await task.update({ queueWhenReady: true }, { transaction: write.transaction });
  }
};

// Creates a card inside the caller's write, after the checks of the file header, and answers the
// row; the planning module (planning/) creates the cards a plan session makes this way, in the same
// transaction as the session's own write. `filedBy` names the session that files the card for its
// leader (planning/rapid.ts fileForLeader): no request body can set it.
export const insertTask = async (
  write: Write,
  actor: MoveActor,
  input: TaskCreate,
  filedBy?: { planSessionId: number },
): Promise<Task> => {
  const { userId } = write;
  await assertRefs(write, input, null);
  if (actor.kind === 'agent') {
    const assignee = input.assignedAgentId ?? null;
    await assertMayAssign(write, actor, null, assignee);
    await assertMayDepend(write, actor, { task: null, assignee }, input.dependsOn ?? []);
  }
  const status = input.status ?? 'backlog';
  const task = await Task.create(
    {
      ...defined({
        notes: input.notes,
        projectId: input.projectId,
        planId: input.planId,
        assignedAgentId: input.assignedAgentId,
        exitTest: input.exitTest,
        links: input.links,
        planSessionId: filedBy?.planSessionId,
      }),
      userId,
      title: input.title,
      status,
    },
    { transaction: write.transaction },
  );
  // a new card has no dependents, so its dependencies cannot make a cycle
  await setDependencies(write, task, input.dependsOn ?? []);
  await TaskEvent.create(
    {
      taskId: task.id,
      userId,
      fromStatus: null,
      toStatus: status,
      actorKind: actor.kind,
      actorAgentId: actor.kind === 'agent' ? actor.agentId : null,
      actorSessionId: actor.kind === 'agent' ? actor.sessionId : null,
    },
    { transaction: write.transaction },
  );
  write.changed.add(task.id);
  return task;
};

export const createTask = async (
  userId: number,
  actor: MoveActor,
  input: TaskCreate,
): Promise<TaskView> =>
  inBoardTransaction(userId, async (write) =>
    viewOfTask(userId, await insertTask(write, actor, input), write.transaction),
  );

const NO_TRIGGER = {
  triggerKind: null,
  triggerText: null,
  triggerTaskId: null,
  triggerAt: null,
  triggerPath: null,
  triggerSinceSha: null,
  triggerFiredAt: null,
} satisfies Partial<TaskAttributes>;

/*
 * The trigger columns for `trigger` on the parked card, after its checks, and the history line it
 * fires with at once when it is met already (null when it waits). `projectId` is the card's project
 * as this write leaves it, and `prepared` the workspace read made for a file trigger.
 */
const triggerValues = async (
  write: Write,
  task: Task,
  trigger: TaskTrigger,
  { projectId, prepared }: { projectId: number | null; prepared: PreparedFileTrigger | null },
): Promise<{ values: Partial<TaskAttributes>; firesNow: string | null }> => {
  if (task.status !== 'parked') {
    throw new BoardError('Only a parked card has a trigger', 'invalid');
  }
  const base = { ...NO_TRIGGER, triggerKind: trigger.kind, triggerText: trigger.text ?? null };
  if (trigger.kind === 'text') return { values: base, firesNow: null };
  if (trigger.kind === 'cardDone') {
    if (trigger.taskId === task.id) {
      throw new BoardError('A card cannot wait on itself', 'invalid');
    }
    await ownedBy(write, async (o) => Task.count(o), trigger.taskId, 'Card');
    const target = await Task.findByPk(trigger.taskId, {
      attributes: ['status'],
      transaction: write.transaction,
    });
    return {
      values: { ...base, triggerTaskId: trigger.taskId },
      firesNow: target?.status === 'done' ? `Card #${trigger.taskId} reached done` : null,
    };
  }
  if (trigger.kind === 'date') {
    const at = new Date(trigger.at);
    if (Number.isNaN(at.getTime())) throw new BoardError('That time is not valid', 'invalid');
    return {
      values: { ...base, triggerAt: at },
      firesNow: at <= new Date() ? `The trigger time ${at.toISOString()} came` : null,
    };
  }
  if (prepared === null || prepared.projectId !== projectId) {
    throw await taskConflict(write, task, "The card's project changed while its trigger was set");
  }
  await assertFileTriggerRoom(write, prepared.projectId, task.id);
  return {
    values: { ...base, triggerPath: trigger.path, triggerSinceSha: prepared.since },
    firesNow: null,
  };
};

/*
 * The acceptance checks and risk a write sets (checks.ts), as column values, with their history
 * lines; who may set them is asked before (assertMayGate). A card with checks has the hub's exitTest,
 * so an exitTest in the same write as checks that leave any, or on a card that has them and keeps
 * them, is refused.
 */
const gateValues = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  input: Pick<TaskFields, 'checks' | 'highRisk' | 'highRiskReason' | 'exitTest'>,
): Promise<Partial<TaskAttributes>> => {
  const { checks, highRisk, highRiskReason, exitTest } = input;
  const values: Partial<TaskAttributes> = {};
  if (highRiskReason !== undefined && highRisk !== true) {
    throw new BoardError(
      'highRiskReason goes only with highRisk true, in the same request',
      'invalid',
    );
  }
  const checked = checks === undefined ? await hasChecks(write, task.id) : checks.length > 0;
  if (exitTest !== undefined && checked) {
    throw new BoardError(
      "This card's exitTest is written by the hub from its acceptance checks: change checks instead (a lead of its assignee, or the owner)",
      'invalid',
    );
  }
  if (checks !== undefined) {
    const rendered = await replaceChecks(write, actor, task, checks);
    // removing every check leaves the exitTest the same request sent, if it sent one
    values.exitTest = rendered === null && exitTest !== undefined ? exitTest : rendered;
  }
  if (highRisk !== undefined) {
    const reason = highRisk ? (highRiskReason ?? task.highRiskReason) : null;
    if (highRisk !== task.highRisk || reason !== task.highRiskReason) {
      Object.assign(values, { highRisk, highRiskReason: reason });
      await noteRisk(write, actor, task, { highRisk, reason });
    }
  }
  return values;
};

// Writes `fields` onto the locked card after the checks of the file header, and bumps its version.
// `prepared` is the workspace read for a file trigger in `input`, made before the transaction.
const applyFields = async (
  write: Write,
  task: Task,
  input: TaskFields,
  { actor, prepared }: { actor: MoveActor; prepared: PreparedFileTrigger | null },
): Promise<void> => {
  const checked =
    input.checks === undefined ? await hasChecks(write, task.id) : input.checks.length > 0;
  await assertRefs(write, input, {
    projectId: task.projectId,
    assignedAgentId: task.assignedAgentId,
    checked,
  });
  const { dependsOn, trigger, checks, highRisk, highRiskReason, ...fields } = input;
  const values: Partial<TaskAttributes> = {
    ...defined(fields),
    ...(await gateValues(write, actor, task, {
      checks,
      highRisk,
      highRiskReason,
      exitTest: fields.exitTest,
    })),
  };
  const projectId = fields.projectId === undefined ? task.projectId : fields.projectId;
  if (
    task.triggerKind === 'fileChange' &&
    task.triggerFiredAt === null &&
    projectId !== task.projectId &&
    trigger === undefined
  ) {
    throw new BoardError(
      "This card's file trigger watches its current project's workspace: set a new trigger or clear it along with the project change",
      'invalid',
    );
  }
  let firesNow: string | null = null;
  if (trigger === null) Object.assign(values, NO_TRIGGER);
  if (trigger !== undefined && trigger !== null) {
    const set = await triggerValues(write, task, trigger, { projectId, prepared });
    Object.assign(values, set.values);
    ({ firesNow } = set);
  }
  if (dependsOn !== undefined) await setDependencies(write, task, dependsOn);
  await task.update({ ...values, version: task.version + 1 }, { transaction: write.transaction });
  write.changed.add(task.id);
  // the trigger is met already (its card done, its time past), so it fires as it is set
  if (firesNow !== null) await fireTrigger(write, task, firesNow);
  // a planned card this edit left waiting on nothing below the gate is queued, as the last of its
  // dependencies reaching the gate would have queued it
  if (dependsOn !== undefined && task.queueWhenReady) {
    const { taskDependencyGate: gate } = await hubSettings();
    await queueIfReady(
      write,
      task,
      gate,
      'Its dependencies were changed, and none is left waiting',
    );
  }
};

export const updateTask = async (
  userId: number,
  taskId: number,
  input: TaskUpdate,
): Promise<TaskView> => {
  const { version, ...fields } = input;
  const prepared = await prepareFileTrigger(userId, taskId, fields);
  return inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    await assertVersion(write, task, version);
    await applyFields(write, task, fields, { actor: { kind: 'owner' }, prepared });
    return viewOfTask(userId, task, write.transaction);
  });
};

export interface AgentTaskChanges {
  // the version the agent last read; required with `notes`, ignored without
  version?: number | undefined;
  fields: TaskFields;
  todos: TodoChanges;
}

/*
 * update_task: an agent's change to a card it may edit (permission.ts assertMayEdit): its fields
 * and its checklist in one write. Its acceptance checks and high-risk mark only as a lead of its
 * assignee (checks.ts assertMayGate). A card the agent does not see is "not found". Fields other than
 * notes are written onto the latest row inside the lock, with no version. `notes` needs the version
 * the agent last read, and a card that has been written since refuses it with 409 and the card as
 * it is now, so neither the agent nor the owner overwrites the other's notes unseen. The checklist
 * never touches the card's row, so ticking a step never makes that notes version stale.
 */
export const updateTaskAsAgent = async (
  userId: number,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  taskId: number,
  changes: AgentTaskChanges,
): Promise<{ task: TaskView; todos: Array<TaskTodoView> }> => {
  // the workspace read comes after the visibility check, so an unseen card says nothing about its
  // project
  let prepared: PreparedFileTrigger | null = null;
  if (changes.fields.trigger?.kind === 'fileChange') {
    await assertSees(userId, actor.agentId, taskId);
    prepared = await prepareFileTrigger(userId, taskId, changes.fields);
  }
  const result = await inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    await assertSees(userId, actor.agentId, taskId);
    await assertMayEdit(write, actor, task);
    const { assignedAgentId, dependsOn, checks, highRisk, highRiskReason, projectId } =
      changes.fields;
    if (checks !== undefined) await assertMayGate(write, actor, task, 'acceptance checks');
    // the project is where the checks run, so on a card with checks it is a lead's to change too
    if (projectId !== undefined && (await hasChecks(write, task.id))) {
      await assertMayGate(write, actor, task, 'project, where its acceptance checks run');
    }
    if (highRisk !== undefined || highRiskReason !== undefined) {
      await assertMayGate(write, actor, task, 'high-risk mark');
    }
    if (assignedAgentId !== undefined) await assertMayAssign(write, actor, task, assignedAgentId);
    if (dependsOn !== undefined) {
      const assignee = assignedAgentId === undefined ? task.assignedAgentId : assignedAgentId;
      await assertMayDepend(write, actor, { task, assignee }, dependsOn);
    }
    // A cardDone trigger may wait only on a card the agent sees, or its firing would say whether an
    // unseen card is done. The other kinds name no card.
    const { trigger } = changes.fields;
    if (trigger?.kind === 'cardDone') await assertSees(userId, actor.agentId, trigger.taskId);
    if (changes.fields.notes !== undefined) {
      if (changes.version === undefined) {
        throw new BoardError(
          'Editing notes needs the version you last read: call read_task and pass its version',
          'invalid',
        );
      }
      if (changes.version !== task.version) {
        throw await taskConflict(
          write,
          task,
          `The card changed since version ${changes.version}; your notes edit was not saved`,
        );
      }
    }
    if (Object.keys(defined(changes.fields)).length > 0) {
      await applyFields(write, task, changes.fields, { actor, prepared });
    }
    const todos = await applyTodoChanges(write, task.id, changes.todos);
    return { task: await viewOfTask(userId, task, write.transaction), todos };
  });
  publishTodos(userId, result.todos);
  return result;
};
