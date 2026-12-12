import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import BoardPlan from '../../database/models/BoardPlan';
import OrgSettings from '../../database/models/OrgSettings';
import Session from '../../database/models/Session';
import type Task from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import TaskVerification from '../../database/models/TaskVerification';
import Worktree from '../../database/models/Worktree';
import { DEFAULT_VERIFY_LENSES } from '../../../shared/validation/Board';
import type { Claim, TaskView, Verdict } from '../../../shared/validation/Board';
import { escapePromptText, neutralizePromptTags } from '../notes/promptText';
import { delegateReach } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { BoardError } from './errors';
import { failLimitOf, reachedFailLimit } from './failLimit';
import { assertLeads } from './permission';
import type { MoveActor } from './permission';
import { viewOfTask } from './views';
import { assertSees } from './visibility';
import { applyDefaultWatch } from './watches';
import { applySideEffects, inBoardTransaction, lockTask, setStatus, taskConflict } from './write';
import type { Write } from './write';

/*
 * Verifiers: agents that check a finished card's claims before it reaches done.
 *
 * Who verifies. An agent with a verifierLens (migration 82) can verify. The allowed agents are the
 * card's plan's own list (boardPlans.verifierAgentIds) when it has one, else the org's
 * (org/verifiers.ts); an empty or missing list means none. A card asks for lenses
 * (tasks.verifyLenses, picked at planning's O12). The card's verifiers are the allowed agents whose
 * lens the card asks for, one session each.
 *
 * Starting. When an agent finishes a card out of inProgress with claims (moves.ts checkedClaims)
 * and the card has verifiers, the move lands in needsReview whatever status it asked for, its
 * history line says verifiers are checking it, and one round of rows is written, each with a
 * session id minted here. After the commit the hub launches those sessions in parallel
 * (sessions/verifiers.ts), each fresh, in the card's project, its first message the framing below: the
 * card's title, exit test and claims with their evidence, the branch of the worker's worktree when it
 * had one, and one instruction to check every criterion as the agent's own definition directs. It
 * never sees the worker's transcript. An agent whose definition edits files (shared/validation/Claude.ts
 * holdsEditingTool) takes over that worktree, so its fixes are commits on the card's branch, and the
 * worktree goes back to the worker's session when the round settles; one that only reads grades.
 * Each verifier session is a child of the card's lead: the session that dispatched the finishing
 * session, else the finishing session itself, else none (a round the owner started on a card no
 * session finished: the hub leads it). So the lead's agent tree lists it and every hold and
 * kill from above reaches it, and it counts under the running-agents limits as any run does.
 * A card with no lenses, or no allowed agent matching them, finishes as before and its leader
 * verifies it.
 *
 * Verdicts. A verifier session calls submit_verdict once; only the session launched for that card
 * may (its id is on a row of the card), and a second verdict is refused. A session that settles
 * without one, or that could not be launched, is recorded as 'none'. Every verdict recorded counts
 * the card as changed, so its row (which carries its latest round's verdicts, views.ts) reaches the
 * owner's clients even when the round is still waiting on another verifier. Once every row of the card's
 * latest round has an answer the round settles, as the hub, if the card is still in needsReview
 * (a leader who moved it meanwhile decided, and the round is then left as it is):
 *  - all pass: the card moves to done;
 *  - any fail: failedVerifications goes up by one and the card moves to blocked, blockedBy lead,
 *    its reason every verifier's findings, so the worker's leader is woken by its watch and decides:
 *    send it back, fix it, or accept it;
 *  - no fail but a verifier ended without a verdict: blocked, blockedBy lead, naming it; not a
 *    failure, and the leader decides. No retries and no timers.
 *
 * The leader rule. Once failedVerifications reaches the card's project's verifyFailLimit (failLimit.ts;
 * null is no limit, so the leader decides every time), no agent may send the card
 * from blocked back to queued or inProgress (permission.ts): the leader fixes it itself and moves it
 * to done, or escalates it (escalateTask). Escalating reassigns the card to the escalating leader
 * and wakes that leader's own lead, the session that dispatched it when that session's agent leads
 * it; with no such lead it is the top of the chain, and the card goes blockedBy patrick for an
 * Inbox approve or reject.
 */

export interface VerifierLaunch {
  agentId: number;
  sessionId: string;
  lens: string;
}

export interface SettledRound {
  userId: number;
  projectId: number;
  branch: string;
  workerSessionId: string | null;
  verifierSessionIds: Array<string>;
}

// What sessions/verifiers.ts launches after a round's commit.
export interface VerificationRound {
  userId: number;
  taskId: number;
  projectId: number | null;
  leadSessionId: string | null;
  text: string;
  launches: Array<VerifierLaunch>;
}

interface Verifier {
  agentId: number;
  name: string;
  lens: string;
}

// The allowed list for a card: its plan's own, else the org's, else none.
export const allowedVerifierIds = async (
  userId: number,
  planId: number | null,
  transaction: Write['transaction'] | null = null,
): Promise<Array<number>> => {
  const plan =
    planId === null
      ? null
      : await BoardPlan.findOne({
          attributes: ['verifierAgentIds'],
          where: { id: planId, userId },
          transaction,
        });
  if (plan?.verifierAgentIds !== null && plan?.verifierAgentIds !== undefined) {
    return plan.verifierAgentIds;
  }
  return (await OrgSettings.findByPk(userId, { transaction }))?.verifierAgentIds ?? [];
};

// The allowed agents that carry a lens, by name: what planning's O12 offers.
export const allowedVerifiers = async (
  userId: number,
  planId: number | null,
  transaction: Write['transaction'] | null = null,
): Promise<Array<Verifier>> => {
  const ids = await allowedVerifierIds(userId, planId, transaction);
  if (ids.length === 0) return [];
  const agents = await Agent.findAll({
    attributes: ['id', 'name', 'verifierLens'],
    where: { userId, id: ids, verifierLens: { [Op.ne]: null } },
    order: [
      ['name', 'ASC'],
      ['id', 'ASC'],
    ],
    transaction,
  });
  return agents.map((agent) => ({
    agentId: agent.id,
    name: agent.name,
    lens: agent.verifierLens ?? '',
  }));
};

const verifiersOf = async (write: Write, task: Task): Promise<Array<Verifier>> => {
  const lenses = task.verifyLenses.length === 0 ? DEFAULT_VERIFY_LENSES : task.verifyLenses;
  const allowed = await allowedVerifiers(write.userId, task.planId, write.transaction);
  return allowed.filter((verifier) => lenses.includes(verifier.lens));
};

// The branch of the worker's live worktree in the card's project, when it had one.
const workerBranch = async (
  write: Write,
  task: Task,
  sessionId: string | null,
): Promise<string | null> =>
  task.projectId === null || sessionId === null
    ? null
    : ((
        await Worktree.findOne({
          attributes: ['branch'],
          where: { userId: write.userId, sessionId, projectId: task.projectId },
          transaction: write.transaction,
        })
      )?.branch ?? null);

// The verifier's first message: the card and the claims, nothing of the worker's run.
export const framingOf = (
  task: Task,
  claims: ReadonlyArray<Claim>,
  branch: string | null,
): string =>
  [
    `You are verifying card #${task.id} "${escapePromptText(task.title)}". Another agent finished it and made the claims below. Check every criterion as your agent definition directs.`,
    branch === null
      ? "The worker's changes are in the project as you see it."
      : `The worker's changes are on branch ${branch}.`,
    `Exit test:\n${neutralizePromptTags(task.exitTest ?? '(none)')}`,
    `Claims:\n${claims.map((claim, index) => `${index + 1}. ${neutralizePromptTags(claim.criterion)}\n   Evidence: ${neutralizePromptTags(claim.evidence)}`).join('\n')}`,
    `When you are done, call submit_verdict once with taskId ${task.id}: verdict "pass" when every claim holds, "fail" when any does not, with findings saying what you found (for a fail, what is wrong and where). Ending without a verdict leaves the decision to the worker's leader.`,
  ].join('\n\n');

/*
 * Inside the finishing move (moves.ts performMove), once its claims are checked: the card's
 * verifiers, and the note the move's history line gains, or null when it has none and the move goes
 * on as asked.
 */
export const verifiersForFinish = async (
  write: Write,
  task: Task,
  claims: ReadonlyArray<Claim> | undefined,
): Promise<{ verifiers: Array<Verifier>; note: string } | null> => {
  if (claims === undefined) return null;
  const verifiers = await verifiersOf(write, task);
  if (verifiers.length === 0) return null;
  const who = verifiers.map((verifier) => `${verifier.name} (${verifier.lens})`).join(', ');
  return {
    verifiers,
    note: `Verifiers are checking it: ${who}. The hub moves it to done when all pass, or to blocked for the leader with their findings.`,
  };
};

const workerSessionOf = async (write: Write, task: Task): Promise<string | null> => {
  const finish = await TaskEvent.findOne({
    attributes: ['actorSessionId'],
    where: { userId: write.userId, taskId: task.id, toStatus: 'needsReview' },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  return finish?.actorSessionId ?? null;
};

const finishersLeadOf = async (
  write: Write,
  workerSessionId: string | null,
): Promise<string | null> =>
  workerSessionId === null
    ? null
    : ((
        await Session.findOne({
          attributes: ['parentSessionId'],
          where: { id: workerSessionId, userId: write.userId },
          transaction: write.transaction,
        })
      )?.parentSessionId ?? workerSessionId);

// Writes the round's rows after the move to needsReview; the launch goes out after the commit.
export const startRound = async (
  write: Write,
  task: Task,
  {
    verifiers,
    claims,
    workerSessionId,
    leadSessionId: givenLead,
  }: {
    verifiers: ReadonlyArray<Verifier>;
    claims: ReadonlyArray<Claim>;
    workerSessionId: string | null;
    leadSessionId?: string | undefined;
  },
): Promise<void> => {
  const last: number | null = await TaskVerification.max('round', {
    where: { userId: write.userId, taskId: task.id },
    transaction: write.transaction,
  });
  const round = (last ?? 0) + 1;
  const worker = workerSessionId ?? (await workerSessionOf(write, task));
  const leadSessionId = givenLead ?? (await finishersLeadOf(write, worker));
  const branch = await workerBranch(write, task, worker);
  const launches = verifiers.map((verifier) => ({
    agentId: verifier.agentId,
    lens: verifier.lens,
    sessionId: crypto.randomUUID(),
  }));
  const text = framingOf(task, claims, branch);
  await TaskVerification.bulkCreate(
    launches.map((launch) => ({
      userId: write.userId,
      taskId: task.id,
      round,
      leadSessionId,
      launchText: text,
      worktreeBranch: branch,
      ...launch,
    })),
    { transaction: write.transaction },
  );
  write.verifications.push({
    userId: write.userId,
    taskId: task.id,
    projectId: task.projectId,
    leadSessionId,
    text,
    launches,
  });
};

const verdictLine = (row: TaskVerification, names: Map<number, string>): string => {
  const who = `${names.get(row.agentId) ?? `agent #${row.agentId}`} (${row.lens})`;
  if (row.verdict === 'none') {
    return `- ${who} ended without a verdict${row.findings.length === 0 ? '' : `: ${row.findings.join('; ')}`}`;
  }
  return `- ${who}: ${row.verdict}${row.findings.length === 0 ? '' : `\n${row.findings.map((finding) => `  - ${finding}`).join('\n')}`}`;
};

// The start of the history line of an escalation; the after action review counts the cards carrying it.
export const ESCALATED_NOTE = 'Escalated to the';

const leaderRule = (limit: number): string =>
  `After ${limit} failed verifications the card can no longer be sent back to the worker: fix it yourself if you know how and move it to done, otherwise escalate it (move_task with escalate).`;

const noteSettled = async (
  write: Write,
  task: Task,
  rows: ReadonlyArray<TaskVerification>,
): Promise<void> => {
  const branch = rows.find((row) => row.worktreeBranch !== null)?.worktreeBranch ?? null;
  if (branch === null || task.projectId === null) return;
  write.settled.push({
    userId: write.userId,
    projectId: task.projectId,
    branch,
    workerSessionId: await workerSessionOf(write, task),
    verifierSessionIds: rows.map((row) => row.sessionId),
  });
};

// Settles the card's latest round once every row has an answer (see the header).
const settleRound = async (write: Write, task: Task, round: number): Promise<void> => {
  const latest: number | null = await TaskVerification.max('round', {
    where: { userId: write.userId, taskId: task.id },
    transaction: write.transaction,
  });
  if (latest !== round) return;
  const rows = await TaskVerification.findAll({
    where: { userId: write.userId, taskId: task.id, round },
    order: [['id', 'ASC']],
    transaction: write.transaction,
  });
  if (rows.some((row) => row.verdict === null)) return;
  await noteSettled(write, task, rows);
  if (task.status !== 'needsReview') return;
  const agents = await Agent.findAll({
    attributes: ['id', 'name'],
    where: { userId: write.userId, id: rows.map((row) => row.agentId) },
    transaction: write.transaction,
  });
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const lines = rows.map((row) => verdictLine(row, names)).join('\n');
  const { taskDependencyGate: gate } = await hubSettings();
  if (rows.every((row) => row.verdict === 'pass')) {
    await setStatus(write, task, {
      to: 'done',
      actor: { kind: 'hub' },
      note: `Every verifier passed it:\n${lines}`,
    });
  } else if (rows.some((row) => row.verdict === 'fail')) {
    const failed = task.failedVerifications + 1;
    const limit = await failLimitOf(write.userId, task.projectId, write.transaction);
    await task.update({ failedVerifications: failed }, { transaction: write.transaction });
    await setStatus(write, task, {
      to: 'blocked',
      actor: { kind: 'hub' },
      blockedBy: 'lead',
      note: `Verification failed (${limit === null ? `${failed}, this project has no limit` : `${failed} of ${limit}`}). Leader: send it back to the worker, fix it, or accept it.\n${lines}${limit !== null && reachedFailLimit(failed, limit) ? `\n${leaderRule(limit)}` : ''}`,
    });
  } else {
    await setStatus(write, task, {
      to: 'blocked',
      actor: { kind: 'hub' },
      blockedBy: 'lead',
      note: `A verifier ended without a verdict, so the leader decides: send it back to the worker, fix it, or accept it.\n${lines}`,
    });
  }
  await applySideEffects(write, task, 'needsReview', gate);
};

export type VerdictOutcome = 'done' | 'blocked' | 'waiting' | 'stale';

const outcomeOf = (task: Task, before: number): VerdictOutcome => {
  if (task.version === before) return task.status === 'needsReview' ? 'waiting' : 'stale';
  return task.status === 'done' ? 'done' : 'blocked';
};

// submit_verdict: the verdict of the verifier session launched for this card.
export const submitVerdict = async (
  userId: number,
  sessionId: string,
  taskId: number,
  input: { verdict: Verdict; findings: Array<string> },
): Promise<{ task: TaskView; outcome: VerdictOutcome }> =>
  inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId).catch(() => {
      throw new BoardError(notVerifier(taskId), 'notFound');
    });
    const row = await TaskVerification.findOne({
      where: { userId, taskId, sessionId },
      transaction: write.transaction,
    });
    if (row === null) throw new BoardError(notVerifier(taskId), 'notFound');
    if (row.verdict !== null) {
      throw await taskConflict(write, task, `Your verdict on card #${taskId} is in already`);
    }
    await row.update(
      { verdict: input.verdict, findings: input.findings, decidedAt: new Date() },
      { transaction: write.transaction },
    );
    write.changed.add(task.id);
    const before = task.version;
    await settleRound(write, task, row.round);
    return {
      task: await viewOfTask(userId, task, write.transaction),
      outcome: outcomeOf(task, before),
    };
  });

const notVerifier = (taskId: number): string =>
  `Only a verifier session the hub launched for card #${taskId} may submit a verdict on it`;

// The verifier session settled, or could not start, with no verdict in: recorded as 'none' and the
// round settled. Nothing for a session that is no verifier or already answered.
export const endedWithoutVerdict = async (sessionId: string, why: string | null): Promise<void> => {
  const open = await TaskVerification.findOne({ where: { sessionId, verdict: null } });
  if (open === null) return;
  await inBoardTransaction(open.userId, async (write) => {
    const task = await lockTask(write, open.taskId);
    const row = await TaskVerification.findOne({
      where: { id: open.id, verdict: null },
      transaction: write.transaction,
    });
    if (row === null) return;
    await row.update(
      { verdict: 'none', findings: why === null ? [] : [why], decidedAt: new Date() },
      { transaction: write.transaction },
    );
    write.changed.add(task.id);
    await settleRound(write, task, row.round);
  });
};

// The session that dispatched the caller, when that session's agent leads the caller's; null at
// the top of the chain (a session the owner started, or a dispatcher that does not lead it).
const leadSessionOf = async (
  userId: number,
  { agentId, sessionId }: { agentId: number; sessionId: string },
): Promise<string | null> => {
  const own = await Session.findOne({
    attributes: ['parentSessionId'],
    where: { id: sessionId, userId },
  });
  const parentId = own?.parentSessionId ?? null;
  if (parentId === null) return null;
  const above = await Session.findOne({
    attributes: ['id', 'agentId'],
    where: { id: parentId, userId },
  });
  if (above?.agentId === null || above?.agentId === undefined) return null;
  const { targets } = await delegateReach(userId, above.agentId);
  return targets.some((target) => target.agentId === agentId) ? above.id : null;
};

/*
 * move_task with escalate: a leader hands a card blocked on it to its own lead (see the header).
 * The caller must lead the card's assignee and the card must be blocked, blockedBy lead.
 */
export const escalateTask = async (
  userId: number,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  taskId: number,
  reason: string,
): Promise<{ task: TaskView; to: 'lead' | 'patrick' }> => {
  const { agentId } = actor;
  const lead = await leadSessionOf(userId, actor);
  const { taskDependencyGate: gate } = await hubSettings();
  const task = await inBoardTransaction(
    userId,
    async (write) => {
      const locked = await lockTask(write, taskId);
      await assertSees(userId, agentId, taskId, actor.sessionId);
      if (locked.status !== 'blocked' || locked.blockedBy !== 'lead') {
        throw await taskConflict(
          write,
          locked,
          `Card #${taskId} is not blocked on its lead, so there is nothing to escalate`,
        );
      }
      await assertLeads(write, agentId, locked);
      const text = reason.trim();
      if (text === '') throw new BoardError('An escalation needs a reason', 'invalid');
      if (lead === null) {
        await setStatus(write, locked, {
          to: 'blocked',
          actor,
          blockedBy: 'patrick',
          note: `${ESCALATED_NOTE} owner: ${text}`,
        });
      } else {
        await locked.update({ assignedAgentId: agentId }, { transaction: write.transaction });
        await setStatus(write, locked, {
          to: 'blocked',
          actor,
          blockedBy: 'lead',
          note: `${ESCALATED_NOTE} lead of the agent now assigned: ${text}`,
        });
      }
      await applySideEffects(write, locked, 'blocked', gate);
      return viewOfTask(userId, locked, write.transaction);
    },
    // the lead watches the card before the escalation is told, so its watch wakes it
    async (escalated) => {
      if (lead !== null) await applyDefaultWatch(userId, lead, [escalated]);
    },
  );
  return { task, to: lead === null ? 'patrick' : 'lead' };
};
