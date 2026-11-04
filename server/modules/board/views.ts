import type { Transaction } from 'sequelize';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import type BoardPlan from '../../database/models/BoardPlan';
import CheckRun from '../../database/models/CheckRun';
import type Task from '../../database/models/Task';
import TaskCheck from '../../database/models/TaskCheck';
import TaskDependency from '../../database/models/TaskDependency';
import type TaskTodo from '../../database/models/TaskTodo';
import type {
  BoardPlanPageView,
  BoardPlanView,
  TaskDetailView,
  TaskTodoView,
  TaskView,
} from '../../../shared/validation/Board';
import type {
  CheckResultSummary,
  CheckRunStatus,
  CheckRunSummary,
  CheckRunView,
  TaskCheckView,
} from '../../../shared/validation/Checks';

/*
 * The wire shapes of the board's rows (shared/validation/Board.ts): dates as ISO text, a card with
 * the ids it depends on, the name of its agent, while blocked who blocked it, and its acceptance
 * checks with their latest run's status and outcomes (the output tails only in a single card's
 * detail, viewOfTaskDetail). One read of each table serves any number of cards, so the board's list
 * costs a fixed number of queries.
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

export const viewOfPlan = (plan: BoardPlan): BoardPlanView => ({
  id: plan.id,
  userId: plan.userId,
  projectId: plan.projectId,
  title: plan.title,
  status: plan.status,
  level: plan.level,
  style: plan.style,
  rigor: plan.rigor,
  parentPlanId: plan.parentPlanId,
  supersedesPlanId: plan.supersedesPlanId,
  version: plan.version,
  createdAt: plan.createdAt.toISOString(),
  updatedAt: plan.updatedAt.toISOString(),
});

export const pageOfPlan = (plan: BoardPlan): BoardPlanPageView => ({
  ...viewOfPlan(plan),
  body: plan.body,
  paragraphs: plan.paragraphs,
  intentSource: plan.intentSource,
  intentMessageId: plan.intentMessageId,
  styleFields: plan.styleFields,
  measures: plan.measures,
  budgetMinutes: plan.budgetMinutes,
  budgetCostUsd: plan.budgetCostUsd === null ? null : Number(plan.budgetCostUsd),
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
      WHERE e."userId" = :userId AND e."toStatus" = 'blocked' AND e."fromStatus" <> 'blocked'
        AND e."taskId" IN (:blockedIds)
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

const viewOfCheck = (check: TaskCheck): TaskCheckView => ({
  id: check.id,
  kind: check.kind,
  run: check.run,
  what: check.what,
  setByKind: check.setByKind,
  setByAgentId: check.setByAgentId,
  version: check.version,
});

const viewOfRun = (run: CheckRun): CheckRunView => ({
  id: run.id,
  status: run.status,
  tree: run.tree,
  results: run.results,
  error: run.error,
  startedAt: run.startedAt.toISOString(),
  finishedAt: run.finishedAt === null ? null : run.finishedAt.toISOString(),
});

interface LatestRunRow {
  id: number | string;
  taskId: number | string;
  status: CheckRunStatus;
  tree: string | null;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  results: Array<CheckResultSummary>;
}

/*
 * Each card's latest check run, in one read for all of them, carrying only the summary: the run's
 * own columns and, per check, its id, exit code, whether it timed out and its duration, picked out
 * of the results in the database, so no output tail leaves it. The ("taskId", "id" DESC) index
 * serves the DISTINCT ON.
 */
const latestRunsOf = async (
  userId: number,
  taskIds: ReadonlyArray<number>,
  transaction: Transaction | undefined,
): Promise<Map<number, CheckRunSummary>> => {
  const rows = await sequelize.query<LatestRunRow>(
    `WITH "latest" AS (
       SELECT DISTINCT ON ("taskId") "id" FROM "checkRuns"
        WHERE "userId" = :userId AND "taskId" IN (:taskIds)
        ORDER BY "taskId", "id" DESC
     )
     SELECT r."id", r."taskId", r."status", r."tree", r."error", r."startedAt", r."finishedAt",
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                       'checkId', e."item" -> 'checkId',
                       'exitCode', e."item" -> 'exitCode',
                       'timedOut', e."item" -> 'timedOut',
                       'durationMs', e."item" -> 'durationMs') ORDER BY e."position")
                FROM jsonb_array_elements(r."results") WITH ORDINALITY AS e("item", "position")
            ), '[]'::jsonb) AS "results"
       FROM "checkRuns" r JOIN "latest" USING ("id")`,
    {
      replacements: { userId, taskIds },
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  return new Map(
    rows.map((row) => [
      Number(row.taskId),
      {
        id: Number(row.id),
        status: row.status,
        tree: row.tree,
        error: row.error,
        startedAt: new Date(row.startedAt).toISOString(),
        finishedAt: row.finishedAt === null ? null : new Date(row.finishedAt).toISOString(),
        results: row.results,
      },
    ]),
  );
};

// The cards as views, in the order given. `userId` scopes the reads of agents and dependencies.
export const viewsOfTasks = async (
  userId: number,
  tasks: ReadonlyArray<Task>,
  transaction?: Transaction,
): Promise<Array<TaskView>> => {
  if (tasks.length === 0) return [];
  const taskIds = tasks.map((task) => task.id);
  const [dependencies, agents, blockers, checks, runs] = await Promise.all([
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
    TaskCheck.findAll({
      where: { userId, taskId: { [Op.in]: taskIds } },
      order: [['id', 'ASC']],
      ...(transaction === undefined ? {} : { transaction }),
    }),
    latestRunsOf(userId, taskIds, transaction),
  ]);
  const checksOf = new Map<number, Array<TaskCheckView>>();
  for (const check of checks) {
    checksOf.set(check.taskId, [...(checksOf.get(check.taskId) ?? []), viewOfCheck(check)]);
  }
  const dependsOn = new Map<number, Array<number>>();
  for (const { taskId, dependsOnId } of dependencies) {
    dependsOn.set(taskId, [...(dependsOn.get(taskId) ?? []), dependsOnId]);
  }
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  return tasks.map((task) => {
    const agentName = task.assignedAgentId === null ? undefined : names.get(task.assignedAgentId);
    const run = runs.get(task.id);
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
      highRisk: task.highRisk,
      highRiskReason: task.highRiskReason,
      checks: checksOf.get(task.id) ?? [],
      latestRun: run ?? null,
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
): Promise<TaskView> => {
  const [view] = await viewsOfTasks(userId, [task], transaction);
  if (view === undefined) throw new Error('A card has no view');
  return view;
};

// One card with its latest check run whole, output tails included, and its latest backbrief:
// GET /tasks/:id and read_task.
export const viewOfTaskDetail = async (
  userId: number,
  task: Task,
  transaction?: Transaction,
): Promise<TaskDetailView> => {
  const [view, run] = await Promise.all([
    viewOfTask(userId, task, transaction),
    CheckRun.findOne({
      where: { userId, taskId: task.id },
      order: [['id', 'DESC']],
      ...(transaction === undefined ? {} : { transaction }),
    }),
  ]);
  return { ...view, latestRun: run === null ? null : viewOfRun(run), backbrief: task.backbrief };
};
