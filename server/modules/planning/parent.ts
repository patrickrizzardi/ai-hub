import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import {
  cents,
  StoredConstraintsSchema,
  PositioningAnswerSchema,
  LinesAnswerSchema,
} from '../../../shared/planning/strategic';
import type { LinePlan } from '../../../shared/planning/strategic';
import type { ParentFacts } from '../../../shared/planning/experiment';
import {
  ExperimentRecordSchema,
  StrategicRecordSchema,
} from '../../../shared/validation/PlanStyles';
import type { ExperimentRecord, StrategicRecord } from '../../../shared/validation/PlanStyles';
import BoardPlan from '../../database/models/BoardPlan';
import Lesson from '../../database/models/Lesson';
import PlanSession from '../../database/models/PlanSession';
import { delegateReach } from '../org/reach';
import { PlanningError } from './errors';

/*
 * What a child plan reads of its strategic parent (shared/planning/strategic.ts, experiment.ts):
 * the parent's style record and the line of effort the child plans, the facts its answers are held
 * to (the parent's channels, segments, approval gates and spend cap, and what the parent and its
 * other children have committed against the cap), and the rounds the line has had. Also the lessons
 * S3 shows. Nothing here writes; plan_start's checks for opening a child (openLine) refuse with a
 * PlanningError that reaches the agent as the tool's error.
 */

// The most lessons S3 shows, newest first.
export const LESSONS_SHOWN = 20;

// The lessons a strategic plan's S3 shows: the user's approved and applied lessons, newest first.
export const shownLessons = async (
  userId: number,
): Promise<Array<{ id: number; class: string; appliesWhen: string; status: string }>> =>
  (
    await Lesson.findAll({
      attributes: ['id', 'class', 'appliesWhen', 'status'],
      where: { userId, status: { [Op.in]: ['approved', 'applied'] } },
      order: [['id', 'DESC']],
      limit: LESSONS_SHOWN,
    })
  ).map((lesson) => ({
    id: lesson.id,
    class: lesson.class,
    appliesWhen: lesson.appliesWhen,
    status: lesson.status,
  }));

const PARENTS_SHOWN = 20;

export const strategicParents = async (
  userId: number,
  only: number | null,
): Promise<
  Array<{
    planId: number;
    title: string;
    lines: Array<{ key: string; goal: string; owner: number; childPlanIds: Array<number> }>;
  }>
> => {
  const plans = await BoardPlan.findAll({
    where: {
      userId,
      style: 'strategic',
      status: { [Op.notIn]: ['done', 'cancelled'] },
      [Op.or]: [{ approval: null }, { approval: { [Op.ne]: 'pending' } }],
      ...(only === null ? {} : { id: only }),
    },
    order: [['id', 'DESC']],
    limit: PARENTS_SHOWN,
  });
  return plans.flatMap((plan) => {
    const record = v.safeParse(StrategicRecordSchema, plan.styleFields);
    const lines = record.success
      ? v.safeParse(LinesAnswerSchema, record.output.answers['S7'])
      : null;
    if (!record.success || lines === null || !lines.success) return [];
    return [
      {
        planId: plan.id,
        title: plan.title,
        lines: lines.output.lines.map((line) => ({
          key: line.key,
          goal: line.goal,
          owner: line.owner,
          childPlanIds:
            record.output.lines.find((entry) => entry.key === line.key)?.childPlanIds ?? [],
        })),
      },
    ];
  });
};

export interface ParentLine {
  plan: BoardPlan;
  record: StrategicRecord;
  line: LinePlan;
}

// The user's strategic plan `parentPlanId` and its line `lineKey`, or why there is none.
export const parentLineOf = async (
  userId: number,
  parentPlanId: number,
  lineKey: string,
  transaction?: Transaction,
): Promise<ParentLine | { missing: string }> => {
  const plan = await BoardPlan.findOne({
    where: { id: parentPlanId, userId },
    ...(transaction === undefined ? {} : { transaction }),
  });
  if (plan === null) return { missing: `Plan ${parentPlanId} not found` };
  const record = v.safeParse(StrategicRecordSchema, plan.styleFields);
  if (plan.style !== 'strategic' || !record.success) {
    return {
      missing: `Plan ${parentPlanId} is not a committed strategic plan: only a strategic plan's lines of effort have child plans`,
    };
  }
  const lines = v.safeParse(LinesAnswerSchema, record.output.answers['S7']);
  const line = lines.success
    ? lines.output.lines.find((entry) => entry.key === lineKey)
    : undefined;
  if (line === undefined) {
    return {
      missing: `Plan ${parentPlanId} has no line ${lineKey}; its lines are ${record.output.lines.map((entry) => entry.key).join(', ')}`,
    };
  }
  return { plan, record: record.output, line };
};

// The parent's committed child plans of one line (or all its child plans), oldest first.
const childPlans = async (
  userId: number,
  parentPlanId: number,
  transaction?: Transaction,
): Promise<Array<BoardPlan>> =>
  BoardPlan.findAll({
    where: { userId, parentPlanId },
    order: [['id', 'ASC']],
    ...(transaction === undefined ? {} : { transaction }),
  });

const experimentOf = (plan: BoardPlan): ExperimentRecord | null => {
  const record = v.safeParse(ExperimentRecordSchema, plan.styleFields);
  return plan.style === 'experiment' && record.success ? record.output : null;
};

// What a round's answers are held to: the parent's S2 and S6, and what the parent and its child
// plans other than `besides` have committed against its cap (a cancelled child commits nothing).
export const parentFacts = async (
  userId: number,
  parent: ParentLine,
  { besides, transaction }: { besides?: number | null; transaction?: Transaction } = {},
): Promise<ParentFacts> => {
  const constraints = v.parse(StoredConstraintsSchema, parent.record.answers['S2']);
  const positioning = v.safeParse(PositioningAnswerSchema, parent.record.answers['S6']);
  const children = await childPlans(userId, parent.plan.id, transaction);
  const spent = children
    .filter((child) => child.id !== besides && child.status !== 'cancelled')
    .flatMap((child) => {
      const record = experimentOf(child);
      return record === null ? [] : [cents(record.cost.amount)];
    })
    .reduce((sum, amount) => sum + amount, 0);
  return {
    channels: constraints.channels,
    segments: positioning.success
      ? positioning.output.messages.map((message) => message.segment)
      : [],
    gates: constraints.approvalGates,
    cap: { amount: constraints.spendCap.amount, currency: constraints.spendCap.currency ?? null },
    committed: (cents(constraints.spendCap.committed) + spent) / 100,
  };
};

// The rounds a line has committed, oldest first: each experiment child plan of the line that is not
// cancelled, with its round cap.
export const lineRounds = async (
  userId: number,
  parent: ParentLine,
  transaction?: Transaction,
): Promise<Array<{ planId: number; round: number; roundCap: number }>> =>
  (await childPlans(userId, parent.plan.id, transaction)).flatMap((child) => {
    const record = experimentOf(child);
    return record === null || record.lineKey !== parent.line.key || child.status === 'cancelled'
      ? []
      : [{ planId: child.id, round: record.round, roundCap: record.roundCap }];
  });

/*
 * Whether the caller may open a child session on the line now: the parent is neither finished nor
 * still held on an approval (a rejected parent is cancelled, so finished); the line is the
 * caller's or an agent's it leads; every line it comes after has a child plan, the latest of which
 * is done; and no
 * other child of the line is open (an open or waiting planning session, or a child plan neither
 * done nor cancelled), so a line is planned one round at a time. The entry condition is the
 * planner's to show (E1 entryHolds; a rapid line's O4), since it is prose.
 */
export const openLine = async (
  caller: { userId: number; agentId: number },
  parentPlanId: number,
  lineKey: string,
): Promise<ParentLine> => {
  const found = await parentLineOf(caller.userId, parentPlanId, lineKey);
  if ('missing' in found) throw new PlanningError(found.missing);
  const { plan, line } = found;
  if (plan.status === 'done' || plan.status === 'cancelled') {
    throw new PlanningError(`Plan ${plan.id} is ${plan.status}: its lines take no new child plan`);
  }
  if (plan.approval === 'pending') {
    throw new PlanningError(
      `Plan ${plan.id} awaits the owner's approval in their Inbox${plan.approvalTaskId === null ? '' : ` (card #${plan.approvalTaskId})`}: its lines take no child plan while it is held. Do nothing on it`,
    );
  }
  if (line.owner !== caller.agentId) {
    const reports = (await delegateReach(caller.userId, caller.agentId)).targets.map(
      (target) => target.agentId,
    );
    if (!reports.includes(line.owner)) {
      throw new PlanningError(
        `Line ${line.key} is owned by agent ${line.owner}, which is neither you (agent ${caller.agentId}) nor an agent you lead: its owner, or a lead of it, plans its child`,
      );
    }
  }
  const children = await childPlans(caller.userId, plan.id);
  const lineOf = (child: BoardPlan): string | null =>
    experimentOf(child)?.lineKey ??
    found.record.lines.find((entry) => entry.childPlanIds.includes(child.id))?.key ??
    null;
  for (const before of line.after) {
    const latest = children.filter((child) => lineOf(child) === before).at(-1);
    if (latest?.status !== 'done') {
      throw new PlanningError(
        `Line ${line.key} comes after line ${before}, whose child plan is ${latest === undefined ? 'not planned yet' : `#${latest.id}, ${latest.status}`}: plan it once line ${before}'s child plan is done`,
      );
    }
  }
  const live = children.find(
    (child) =>
      lineOf(child) === line.key && child.status !== 'done' && child.status !== 'cancelled',
  );
  if (live !== undefined) {
    throw new PlanningError(
      `Line ${line.key} already has child plan #${live.id}, ${live.status}: a line is planned one round at a time, so finish or cancel it first`,
    );
  }
  const open = await PlanSession.findOne({
    attributes: ['id'],
    where: {
      userId: caller.userId,
      parentPlanId: plan.id,
      lineKey: line.key,
      status: { [Op.in]: ['open', 'awaiting'] },
    },
  });
  if (open !== null) {
    throw new PlanningError(
      `Line ${line.key} is being planned already, in planning session ${open.id}: continue it, or abandon it first`,
    );
  }
  return found;
};

// Whether `owner` is the caller's agent or one it leads.
export const leadsOrIs = async (
  caller: { userId: number; agentId: number },
  owner: number,
): Promise<boolean> =>
  owner === caller.agentId ||
  (await delegateReach(caller.userId, caller.agentId)).targets.some(
    (target) => target.agentId === owner,
  );
