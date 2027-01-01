import type { Transaction } from 'sequelize';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import type BoardPlan from '../../database/models/BoardPlan';
import type Task from '../../database/models/Task';
import TaskDependency from '../../database/models/TaskDependency';
import type TaskTodo from '../../database/models/TaskTodo';
import type {
  BoardPlanPageView,
  BoardPlanView,
  PlanRollup,
  TaskTodoView,
  TaskView,
} from '../../../shared/validation/Board';
import type { TaskVerificationView } from '../../../shared/validation/Verification';
import { DEFAULT_VERIFY_FAIL_LIMIT } from '../../../shared/validation/Project';
import { failLimitsOf } from './failLimit';
import { oneView } from '../oneView';

/*
 * The wire shapes of the board's rows (shared/validation/Board.ts): dates as ISO text, a card with
 * the ids it depends on, the name of its agent, while blocked who blocked it, and the verifier
 * sessions of its latest round. One read of each table serves any number of cards, so the board's
 * list costs a fixed number of queries.
 */

export const viewOfTodo = (todo: TaskTodo): TaskTodoView => ({
  id: todo.id,
  taskId: todo.taskId,
  userId: todo.userId,
  text: todo.text,
  done: todo.done,
  position: todo.position,
  createdAt: todo.createdAt.toISOString(),
  updatedAt: todo.updatedAt.toISOString(),
});

const intentOf = (plan: BoardPlan): string | null => {
  const intent = plan.paragraphs?.intent?.trim();
  return intent === undefined || intent === '' ? null : intent;
};

export const viewOfPlan = (plan: BoardPlan, rollup: PlanRollup): BoardPlanView => ({
  id: plan.id,
  userId: plan.userId,
  projectId: plan.projectId,
  title: plan.title,
  intent: intentOf(plan),
  rollup,
  status: plan.status,
  level: plan.level,
  style: plan.style,
  rigor: plan.rigor,
  parentPlanId: plan.parentPlanId,
  lineKey: plan.lineKey,
  supersedesPlanId: plan.supersedesPlanId,
  approval: plan.approval,
  approvalTaskId: plan.approvalTaskId,
  version: plan.version,
  createdAt: plan.createdAt.toISOString(),
  updatedAt: plan.updatedAt.toISOString(),
});

export const pageOfPlan = (plan: BoardPlan, rollup: PlanRollup): BoardPlanPageView => ({
  ...viewOfPlan(plan, rollup),
  body: plan.body,
  noParentReason: plan.noParentReason,
  paragraphs: plan.paragraphs,
  intentSource: plan.intentSource,
  intentMessageId: plan.intentMessageId,
  styleFields: plan.styleFields,
  measures: plan.measures,
  verifierAgentIds: plan.verifierAgentIds,
  intentReading: plan.intentReading,
  aar: plan.aar,
  aarStartedAt: plan.aarStartedAt?.toISOString() ?? null,
});

type BlockedByActor = NonNullable<TaskView['blockedByActor']>;

// Who made the latest move into blocked of each blocked card, in one read for all of them.
const blockersOf = async (
  userId: number,
  blockedIds: ReadonlyArray<number>,
  transaction: Transaction | undefined,
): Promise<Map<number, BlockedByActor>> => {
  if (blockedIds.length === 0) return new Map();
  const rows = await sequelize.query<{
    taskId: number;
    kind: BlockedByActor['kind'];
    agentId: number | null;
    name: string | null;
  }>(
    `SELECT DISTINCT ON (e."taskId") e."taskId", e."actorKind" AS "kind",
            e."actorAgentId" AS "agentId",
            CASE e."actorKind" WHEN 'agent' THEN a."name" WHEN 'owner' THEN u."name" ELSE 'Hub' END
              AS "name"
       FROM "taskEvents" e
       LEFT JOIN "agents" a ON a."id" = e."actorAgentId" AND a."userId" = e."userId"
       LEFT JOIN "users" u ON u."id" = e."userId"
      WHERE e."userId" = :userId AND e."toStatus" = 'blocked' AND e."taskId" IN (:blockedIds)
      ORDER BY e."taskId", e."at" DESC, e."id" DESC`,
    {
      replacements: { userId, blockedIds },
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  return new Map(
    rows.map((row) => [
      Number(row.taskId),
      {
        kind: row.kind,
        agentId: row.agentId === null ? null : Number(row.agentId),
        name: row.name,
      },
    ]),
  );
};

// The verifier sessions of each card's latest round, in launch order, in one read for all of them.
const verificationsOf = async (
  userId: number,
  taskIds: ReadonlyArray<number>,
  transaction: Transaction | undefined,
): Promise<Map<number, Array<TaskVerificationView>>> => {
  const rows = await sequelize.query<{
    id: number;
    taskId: number;
    round: number;
    agentId: number;
    agentName: string | null;
    lens: string;
    verdict: TaskVerificationView['verdict'];
    findings: Array<string>;
    createdAt: Date;
    decidedAt: Date | null;
  }>(
    `SELECT v."id", v."taskId", v."round", v."agentId", a."name" AS "agentName", v."lens",
            v."verdict", v."findings", v."createdAt", v."decidedAt"
       FROM "taskVerifications" v
       LEFT JOIN "agents" a ON a."id" = v."agentId" AND a."userId" = v."userId"
      WHERE v."userId" = :userId AND v."taskId" IN (:taskIds)
        AND v."round" = (SELECT max(w."round") FROM "taskVerifications" w
                          WHERE w."taskId" = v."taskId" AND w."userId" = v."userId")
      ORDER BY v."taskId", v."id"`,
    {
      replacements: { userId, taskIds },
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  const byTask = new Map<number, Array<TaskVerificationView>>();
  for (const row of rows) {
    const taskId = Number(row.taskId);
    byTask.set(taskId, [
      ...(byTask.get(taskId) ?? []),
      {
        id: Number(row.id),
        round: row.round,
        agentId: Number(row.agentId),
        agentName: row.agentName,
        lens: row.lens,
        verdict: row.verdict,
        findings: row.findings,
        createdAt: new Date(row.createdAt).toISOString(),
        decidedAt: row.decidedAt === null ? null : new Date(row.decidedAt).toISOString(),
      },
    ]);
  }
  return byTask;
};

// The cards as views, in the order given. `userId` scopes the reads of agents and dependencies.
export const viewsOfTasks = async (
  userId: number,
  tasks: ReadonlyArray<Task>,
  transaction?: Transaction,
): Promise<Array<TaskView>> => {
  if (tasks.length === 0) return [];
  const [dependencies, agents, blockers, verifications, failLimits] = await Promise.all([
    TaskDependency.findAll({
      where: { userId, taskId: { [Op.in]: tasks.map((task) => task.id) } },
      order: [['dependsOnId', 'ASC']],
      ...(transaction === undefined ? {} : { transaction }),
    }),
    Agent.findAll({
      attributes: ['id', 'name'],
      where: {
        userId,
        id: {
          [Op.in]: tasks.flatMap((task) =>
            task.assignedAgentId === null ? [] : [task.assignedAgentId],
          ),
        },
      },
      ...(transaction === undefined ? {} : { transaction }),
    }),
    blockersOf(
      userId,
      tasks.filter((task) => task.status === 'blocked').map((task) => task.id),
      transaction,
    ),
    verificationsOf(
      userId,
      tasks.map((task) => task.id),
      transaction,
    ),
    failLimitsOf(
      userId,
      tasks.map((task) => task.projectId),
      transaction,
    ),
  ]);
  const dependsOn = new Map<number, Array<number>>();
  for (const { taskId, dependsOnId } of dependencies) {
    dependsOn.set(taskId, [...(dependsOn.get(taskId) ?? []), dependsOnId]);
  }
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  return tasks.map((task) => {
    const agentName = task.assignedAgentId === null ? undefined : names.get(task.assignedAgentId);
    return {
      id: task.id,
      userId: task.userId,
      projectId: task.projectId,
      planId: task.planId,
      title: task.title,
      notes: task.notes,
      status: task.status,
      statusChangedAt: task.statusChangedAt.toISOString(),
      assignedAgentId: task.assignedAgentId,
      assignedAgent:
        task.assignedAgentId === null || agentName === undefined
          ? null
          : { id: task.assignedAgentId, name: agentName },
      blockedByActor: task.status === 'blocked' ? (blockers.get(task.id) ?? null) : null,
      acceptedSessionId: task.acceptedSessionId,
      exitTest: task.exitTest,
      links: task.links,
      claims: task.claims,
      verifyLenses: task.verifyLenses,
      failedVerifications: task.failedVerifications,
      verifyFailLimit: failLimits.has(task.projectId)
        ? (failLimits.get(task.projectId) ?? null)
        : DEFAULT_VERIFY_FAIL_LIMIT,
      verifications: verifications.get(task.id) ?? [],
      blockedBy: task.blockedBy,
      blockedReason: task.blockedReason,
      triggerKind: task.triggerKind,
      triggerText: task.triggerText,
      triggerTaskId: task.triggerTaskId,
      triggerAt: task.triggerAt === null ? null : task.triggerAt.toISOString(),
      triggerPath: task.triggerPath,
      triggerFiredAt: task.triggerFiredAt === null ? null : task.triggerFiredAt.toISOString(),
      dependencyFlag: task.dependencyFlag,
      dependsOn: dependsOn.get(task.id) ?? [],
      version: task.version,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  });
};

export const viewOfTask = async (
  userId: number,
  task: Task,
  transaction?: Transaction,
): Promise<TaskView> =>
  oneView(
    async (rows) => viewsOfTasks(userId, rows, transaction),
    task,
    () => new Error('A card has no view'),
  );
