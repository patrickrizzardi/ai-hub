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
import type { TaskCreate, TaskUpdate, TaskView } from '../../../shared/validation/Board';
import { BoardError } from './errors';
import type { MoveActor } from './permission';
import { viewOfTask } from './views';
import { assertVersion, defined, inBoardTransaction, lockTask, taskConflict } from './write';
import type { Write } from './write';

/*
 * Creating a card and editing its fields (status changes are moves.ts). Both run in the board's
 * write transaction (write.ts). A body that names a project, plan, agent or card that is not the
 * user's answers 400 before anything is written; the composite keys of migration 51 would refuse
 * it too, but with a message that is not for a user.
 *
 * Dependencies: `dependsOn` replaces the card's whole list. A list that makes the card wait,
 * directly or through other cards, on itself answers 409 with the card. Dependency edits of one
 * user run one at a time (an advisory lock), so two edits that are each fine alone cannot together
 * make a cycle.
 *
 * A trigger can be set only while the card is parked; null clears it. A cardDone trigger names
 * another of the user's cards.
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

export const createTask = async (
  userId: number,
  actor: MoveActor,
  input: TaskCreate,
): Promise<TaskView> =>
  inBoardTransaction(userId, async (write) => {
    await assertRefs(write, input);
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
    return viewOfTask(userId, task, write.transaction);
  });

export const updateTask = async (
  userId: number,
  taskId: number,
  input: TaskUpdate,
): Promise<TaskView> =>
  inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    await assertVersion(write, task, input.version);
    await assertRefs(write, input);
    const { version: _version, dependsOn, trigger, ...fields } = input;
    const values: Partial<TaskAttributes> = defined(fields);
    if (trigger !== undefined) {
      if (trigger === null) {
        Object.assign(values, {
          triggerKind: null,
          triggerText: null,
          triggerTaskId: null,
          triggerFiredAt: null,
        });
      } else {
        if (task.status !== 'parked') {
          throw new BoardError('Only a parked card has a trigger', 'invalid');
        }
        if (trigger.kind === 'cardDone') {
          if (trigger.taskId === task.id) {
            throw new BoardError('A card cannot wait on itself', 'invalid');
          }
          await ownedBy(write, async (o) => Task.count(o), trigger.taskId, 'Card');
        }
        Object.assign(values, {
          triggerKind: trigger.kind,
          triggerText: trigger.text ?? null,
          triggerTaskId: trigger.kind === 'cardDone' ? trigger.taskId : null,
          triggerFiredAt: null,
        } satisfies Partial<TaskAttributes>);
      }
    }
    if (dependsOn !== undefined) await setDependencies(write, task, dependsOn);
    await task.update({ ...values, version: task.version + 1 }, { transaction: write.transaction });
    write.changed.add(task.id);
    return viewOfTask(userId, task, write.transaction);
  });
