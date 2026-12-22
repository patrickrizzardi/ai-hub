import type { Transaction } from 'sequelize';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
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
import { workingStatuses } from '../../../shared/validation/Board';
import { hubSettings } from '../settings/hubSettings';
import { BoardError } from './errors';
import { assertMayAssign, assertMayDepend, assertMayEdit } from './permission';
import type { MoveActor } from './permission';
import { applyTodoChanges, publishTodos } from './todos';
import type { TodoChanges } from './todos';
import { assertFileTriggerRoom, prepareFileTrigger } from './triggers';
import { queuePlanSync } from './planStatus';
import type { PreparedFileTrigger } from './triggers';
import { afterLensesSet, creationNote, editedLenses, newCardLenses } from './verifyLenses';
import { viewOfTask } from './views';
import { assertSees } from './visibility';
import {
  assertVersion,
  defined,
  applySideEffects,
  fireTrigger,
  holdingPlan,
  inBoardTransaction,
  lockTask,
  queueIfReady,
  setStatus,
  taskConflict,
} from './write';
import type { Actor, Write } from './write';

/*
 * Creating a card and editing its fields (status changes are moves.ts). Both run in the board's
 * write transaction (write.ts). A body that names a project, plan, agent or card that is not the
 * user's answers 400 before anything is written; the composite keys of migration 52 would refuse
 * it too, but with a message that is not for a user.
 *
 * Dependencies: `dependsOn` replaces the card's whole list. A list that makes the card wait,
 * directly or through other cards, on itself answers 409 with the card. Dependency edits of one
 * user run one at a time (an advisory lock), so two edits that are each fine alone cannot together
 * make a cycle.
 *
 * A card that is inProgress, held by the session that accepted it, and gets a new assignee (or none)
 * goes back to queued in the same write (applyFields), through the normal status path: its holder
 * is no longer its assignee and could not finish it, and the new assignee never accepted it, so
 * the new assignee starts it with accept_task. A card in any other status keeps its status.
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

const assertRefs = async (
  write: Write,
  refs: {
    projectId?: number | null | undefined;
    planId?: number | null | undefined;
    assignedAgentId?: number | null | undefined;
  },
): Promise<void> => {
  if (refs.projectId !== undefined && refs.projectId !== null) {
    await ownedBy(write, async (o) => Project.count(o), refs.projectId, 'Project');
  }
  if (refs.planId !== undefined && refs.planId !== null) {
    await ownedBy(write, async (o) => BoardPlan.count(o), refs.planId, 'Plan');
  }
  if (refs.assignedAgentId !== undefined && refs.assignedAgentId !== null) {
    await ownedBy(write, async (o) => Agent.count(o), refs.assignedAgentId, 'Agent');
  }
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

// Sets the dependencies of a card a plan files already started, for work that ran before the plan
// committed (planning/rapid.ts): like linkPlannedTask, with the existence and cycle checks and no
// agent's sight, but the card is not queued by the hub, since it is past the backlog.
export const linkRecordedTask = async (
  write: Write,
  task: Task,
  dependsOn: ReadonlyArray<number>,
): Promise<void> => {
  if (task.status !== 'inProgress') throw new Error(`Recorded card ${task.id} is not inProgress`);
  await setDependencies(write, task, dependsOn);
};

interface Opening {
  at: Date;
  note: string;
  actor: Extract<Actor, { kind: 'agent' }>;
}

const recordCreation = async (
  write: Write,
  task: Task,
  {
    actor,
    opening,
    noneReason,
  }: { actor: Actor; opening: Opening | undefined; noneReason: string | null },
): Promise<void> => {
  const opener = opening?.actor ?? actor;
  await TaskEvent.create(
    {
      taskId: task.id,
      userId: write.userId,
      fromStatus: null,
      toStatus: task.status,
      actorKind: opener.kind,
      actorAgentId: opener.kind === 'agent' ? opener.agentId : null,
      actorSessionId: opener.kind === 'agent' ? opener.sessionId : null,
      ...(opening === undefined ? {} : { at: opening.at }),
      note: creationNote(opening?.note ?? null, noneReason),
    },
    { transaction: write.transaction },
  );
};

// Creates a card inside the caller's write, after the checks of the file header, and answers the
// row; the planning module (planning/) creates the cards a plan session makes this way, in the same
// transaction as the session's own write. `filedBy` names the planning session that files the card
// for the owner's approval (planning/sessions.ts fileApproval); `baseCommit` is the commit the
// project's default branch was on as planning filed the card (execution.ts projectTip): no request
// body can set either.
export const insertTask = async (
  write: Write,
  actor: Actor,
  input: TaskCreate,
  filedBy?: {
    planSessionId?: number | undefined;
    baseCommit?: string | null | undefined;
    verifyLenses?: ReadonlyArray<string> | undefined;
    lensesRequired?: boolean | undefined;
    verifyNoneReason?: string | undefined;
    // for a card the plan files for work that already ran (planning/rapid.ts): the card starts
    // inProgress, and its one creation history line (from nothing to inProgress) is stamped `at`,
    // made by the session that did the work, with this note
    opening?:
      | {
          at: Date;
          note: string;
          actor: Extract<Actor, { kind: 'agent' }>;
        }
      | undefined;
  },
): Promise<Task> => {
  const { userId } = write;
  await assertRefs(write, input);
  if (actor.kind === 'agent') {
    const assignee = input.assignedAgentId ?? null;
    await assertMayAssign(write, actor, null, assignee);
    await assertMayDepend(write, actor, { task: null, assignee }, input.dependsOn ?? []);
  }
  const lensed = await newCardLenses(write, input, filedBy);
  const status = filedBy?.opening === undefined ? (input.status ?? 'backlog') : 'inProgress';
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
        baseCommit: filedBy?.baseCommit ?? undefined,
        verifyLenses: lensed.lenses === undefined ? undefined : [...lensed.lenses],
      }),
      userId,
      title: input.title,
      status,
    },
    { transaction: write.transaction },
  );
  // a new card has no dependents, so its dependencies cannot make a cycle
  await setDependencies(write, task, input.dependsOn ?? []);
  await recordCreation(write, task, {
    actor,
    opening: filedBy?.opening,
    noneReason: lensed.noneReason,
  });
  write.changed.add(task.id);
  queuePlanSync(write, task.planId, { reopened: false });
  return task;
};

export const createTask = async (
  userId: number,
  actor: MoveActor,
  input: TaskCreate,
  { lensesRequired = false }: { lensesRequired?: boolean } = {},
): Promise<TaskView> =>
  inBoardTransaction(userId, async (write) =>
    viewOfTask(
      userId,
      await insertTask(write, actor, input, { lensesRequired }),
      write.transaction,
    ),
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

// An inProgress card whose assignee just changed goes back to queued: the new assignee starts it
// with accept_task (the file header). The move clears the accepting session; its watchers are woken
// like any move's, and the session that held the card is told it lost it, watching the card or not
// (the change's reassignedTo, sessions/boardWake.ts).
const requeueReassigned = async (
  write: Write,
  task: Task,
  { actor, previousAssignee }: { actor: Actor; previousAssignee: number | null },
): Promise<void> => {
  const { taskDependencyGate: gate } = await hubSettings();
  const to = task.assignedAgentId === null ? 'no agent' : `agent #${task.assignedAgentId}`;
  const from = previousAssignee === null ? 'no agent' : `agent #${previousAssignee}`;
  await setStatus(write, task, {
    to: 'queued',
    actor,
    reassignedTo: { agentId: task.assignedAgentId },
    note: `Reassigned from ${from} to ${to} while in progress: queued again, the new assignee starts it with accept_task`,
  });
  await applySideEffects(write, task, 'inProgress', gate);
};

// Writes `fields` onto the locked card after the checks of the file header, and bumps its version.
// `prepared` is the workspace read for a file trigger in `input`, made before the transaction;
// `actor` is who made the edit, recorded on the requeue of a reassigned inProgress card.
const applyFields = async (
  write: Write,
  task: Task,
  input: TaskFields,
  { prepared, actor }: { prepared: PreparedFileTrigger | null; actor: Actor },
): Promise<void> => {
  await assertRefs(write, input);
  const { dependsOn, trigger, verifyLenses, verifyNoneReason, ...fields } = input;
  const values: Partial<TaskAttributes> = defined(fields);
  const lensed = await editedLenses(write, task, {
    planId: fields.planId,
    verifyLenses,
    verifyNoneReason,
  });
  if (lensed.lenses !== undefined) values.verifyLenses = lensed.lenses;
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
  const previousAssignee = task.assignedAgentId;
  const wasInProgress = task.status === 'inProgress';
  const previousPlan = task.planId;
  await task.update({ ...values, version: task.version + 1 }, { transaction: write.transaction });
  write.changed.add(task.id);
  if (task.planId !== previousPlan) {
    // the card left one plan and joined another: each follows its cards (planStatus.ts)
    queuePlanSync(write, previousPlan, { reopened: false });
    queuePlanSync(write, task.planId, { reopened: false });
  }
  if (
    wasInProgress &&
    fields.assignedAgentId !== undefined &&
    fields.assignedAgentId !== previousAssignee
  ) {
    await requeueReassigned(write, task, { actor, previousAssignee });
  }
  await afterLensesSet(write, task, actor, lensed);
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
    await applyFields(write, task, fields, { prepared, actor: { kind: 'owner' } });
    return viewOfTask(userId, task, write.transaction);
  });
};

// An agent cannot take a card off a plan that holds its cards (write.ts holdingPlan): it would start
// work the owner has not approved. Moving a card not yet started onto one only holds it (assertStartedNotOntoHeld refuses a started one).
const assertNotHeld = async (write: Write, task: Task): Promise<void> => {
  const held = await holdingPlan(write, task.planId);
  if (held === null) return;
  const plan = held.depth === 0 ? 'its plan' : `plan #${held.id}, which its plan carries,`;
  const why =
    held.approval === 'pending' ? "awaits the owner's approval" : 'was rejected by the owner';
  throw await taskConflict(
    write,
    task,
    `Card #${task.id} stays on plan #${task.planId ?? '?'}: ${plan} ${why}, and only the owner moves a card off it`,
  );
};

const assertStartedNotOntoHeld = async (
  write: Write,
  task: Task,
  targetPlanId: number | null,
): Promise<void> => {
  if (targetPlanId === null || !workingStatuses.includes(task.status)) return;
  const held = await holdingPlan(write, targetPlanId);
  if (held === null) return;
  const why =
    held.approval === 'pending' ? "awaits the owner's approval" : 'was rejected by the owner';
  throw await taskConflict(
    write,
    task,
    `Card #${task.id} is ${task.status}, and plan #${targetPlanId} ${why}: only the owner moves a started card onto it`,
  );
};

export interface AgentTaskChanges {
  // the version the agent last read; required with `notes`, ignored without
  version?: number | undefined;
  fields: TaskFields;
  todos: TodoChanges;
}

/*
 * update_task: an agent's change to a card it may edit (permission.ts assertMayEdit): its fields
 * and its checklist in one write. A card on a plan that holds its cards (awaiting the owner's
 * approval, or rejected) cannot be moved off that plan by an agent (assertNotHeld). A card the agent does not see is "not found". Fields other than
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
    await assertSees(userId, actor.agentId, taskId, actor.sessionId);
    prepared = await prepareFileTrigger(userId, taskId, changes.fields);
  }
  const result = await inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    await assertSees(userId, actor.agentId, taskId, actor.sessionId);
    await assertMayEdit(write, actor, task);
    const { assignedAgentId, dependsOn, planId } = changes.fields;
    if (planId !== undefined && planId !== task.planId) {
      await assertNotHeld(write, task);
      await assertStartedNotOntoHeld(write, task, planId);
    }
    if (assignedAgentId !== undefined) await assertMayAssign(write, actor, task, assignedAgentId);
    if (dependsOn !== undefined) {
      const assignee = assignedAgentId === undefined ? task.assignedAgentId : assignedAgentId;
      await assertMayDepend(write, actor, { task, assignee }, dependsOn);
    }
    // A cardDone trigger may wait only on a card the agent sees, or its firing would say whether an
    // unseen card is done. The other kinds name no card.
    const { trigger } = changes.fields;
    if (trigger?.kind === 'cardDone') {
      await assertSees(userId, actor.agentId, trigger.taskId, actor.sessionId);
    }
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
      await applyFields(write, task, changes.fields, { prepared, actor });
    }
    const todos = await applyTodoChanges(write, task.id, changes.todos);
    return { task: await viewOfTask(userId, task, write.transaction), todos };
  });
  publishTodos(userId, result.todos);
  return result;
};
