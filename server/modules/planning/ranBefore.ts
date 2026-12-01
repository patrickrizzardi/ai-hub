import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import type { CardPlan } from '../../../shared/planning/rapid';
import Project from '../../database/models/Project';
import Run from '../../database/models/Run';
import Session from '../../database/models/Session';
import { readable } from '../board/triggers';
import { repoGit } from '../git/repoGit';
import { defaultTip } from '../worktrees/shared';
import { repoPath } from '../worktrees/paths';

/*
 * O9's ranBefore: a card for work that finished before the plan committed (the planner names the
 * sessions that did it and a commit that proves it). The hub reads the card's time span from the
 * sessions' run records (the runs table), never from anything the planner typed.
 *
 * readRanBefore answers, for every ranBefore card of an O9 answer, one of:
 *  - why the card is refused (each refusal names its failure):
 *      every session exists and is the owner's (the hub user's);
 *      each session's agent is the card's owner;
 *      each session is in the caller's dispatch tree (dispatched by the caller, at any depth);
 *      each session has at least one run and no open run (a still-running session is filed without
 *      ranBefore);
 *      evidence is a commit on the project's default branch in the hub's repository (for a GitHub
 *      project, as of the last fetch);
 *  - or the card's span: the earliest run start, the latest run end, and the evidence as a full sha.
 * It runs when O9 is answered and again as the plan commits, since a session can start a new run in
 * between.
 */

export interface RanBeforeSpan {
  sessionIds: ReadonlyArray<string>;
  // the earliest startedAt and the latest endedAt over the sessions' runs
  startedAt: Date;
  finishedAt: Date;
  // the evidence commit, as the full sha it resolves to
  evidence: string;
}

export type RanBeforeRead = { problem: string } | { spans: ReadonlyMap<string, RanBeforeSpan> };

interface Caller {
  userId: number;
  sessionId: string;
}

// The deepest chain of dispatching sessions followed; far more than any real tree.
const DISPATCH_DEPTH_MAX = 50;

/*
 * The ids among `sessionIds` that the caller dispatched, at any depth: the chain of dispatching
 * sessions (parentSessionId) above each id is read, a level at a time, until it meets the caller or
 * ends. O(d) queries for chains of depth d at most DISPATCH_DEPTH_MAX; O(n) memory for the n
 * sessions read.
 */
const dispatchedBy = async (
  caller: Caller,
  sessionIds: ReadonlyArray<string>,
  transaction: Transaction | null,
): Promise<Set<string>> => {
  const parentOf = new Map<string, string | null>();
  let frontier = [...sessionIds];
  for (let depth = 0; depth < DISPATCH_DEPTH_MAX && frontier.length > 0; depth += 1) {
    const rows = await Session.findAll({
      attributes: ['id', 'parentSessionId'],
      where: { userId: caller.userId, id: { [Op.in]: frontier } },
      transaction,
    });
    for (const row of rows) parentOf.set(row.id, row.parentSessionId);
    frontier = [
      ...new Set(
        rows.flatMap((row) =>
          row.parentSessionId === null ||
          row.parentSessionId === caller.sessionId ||
          parentOf.has(row.parentSessionId)
            ? []
            : [row.parentSessionId],
        ),
      ),
    ];
  }
  const found = new Set<string>();
  for (const id of sessionIds) {
    let above = parentOf.get(id) ?? null;
    for (let steps = 0; above !== null && steps < DISPATCH_DEPTH_MAX; steps += 1) {
      if (above === caller.sessionId) {
        found.add(id);
        break;
      }
      above = parentOf.get(above) ?? null;
    }
  }
  return found;
};

// Why a session's runs do not show finished work, or null when it has runs and none is open.
const runsProblem = (sessionId: string, runs: ReadonlyArray<Run>): string | null => {
  if (runs.length === 0) {
    return `Session ${sessionId} has no run record, so there is no time to take from it: file the card without ranBefore`;
  }
  return runs.some((run) => run.endedAt === null)
    ? `Session ${sessionId} is still running (a run of it is open): file it without ranBefore`
    : null;
};

// The evidence commit as a full sha on the project's default branch, or why it is refused.
const evidenceOf = async (
  caller: Caller,
  evidence: string,
  transaction: Transaction | null,
): Promise<{ sha: string } | { problem: string }> => {
  const run = await Session.findOne({
    attributes: ['projectId'],
    where: { id: caller.sessionId, userId: caller.userId },
    transaction,
  });
  const project =
    run?.projectId === null || run?.projectId === undefined
      ? null
      : await Project.findOne({
          attributes: ['id', 'status', 'githubUrl', 'hubCheckout'],
          where: { id: run.projectId, userId: caller.userId },
          transaction,
        });
  if (project === null || !readable(project)) {
    return {
      problem: `The evidence ${evidence} cannot be checked: your session is not in a project whose repository the hub reads. Move to the project with change_project, or file the card without ranBefore`,
    };
  }
  const repoDir = repoPath(project.id);
  try {
    const sha = await repoGit.tipOf(repoDir, evidence);
    if (sha === null) {
      return {
        problem: `The evidence ${evidence} is not a commit in the project's repository: name a commit sha on the default branch`,
      };
    }
    const tip = await defaultTip(project.id, project.githubUrl !== null);
    if (tip === null || !(await repoGit.isAncestor(repoDir, sha, tip))) {
      return {
        problem: `The evidence ${evidence} is not on the project's default branch (as of the hub's last fetch): name a commit that landed there`,
      };
    }
    return { sha };
  } catch (error) {
    console.error(`Reading the evidence commit ${evidence} failed`, error);
    return {
      problem: `The evidence ${evidence} could not be read from the project's repository (a short sha may be ambiguous: give more digits)`,
    };
  }
};

// One ranBefore card's span, or why it is refused.
const spanOf = async (
  caller: Caller,
  card: CardPlan,
  read: {
    sessions: ReadonlyMap<string, Session>;
    runsBySession: ReadonlyMap<string, ReadonlyArray<Run>>;
    dispatched: ReadonlySet<string>;
    transaction: Transaction | null;
  },
): Promise<{ span: RanBeforeSpan } | { problem: string }> => {
  const { sessions, runsBySession, dispatched, transaction } = read;
  const { ranBefore } = card;
  if (ranBefore === undefined) throw new Error(`Card ${card.key} has no ranBefore`);
  for (const sessionId of ranBefore.sessionIds) {
    const session = sessions.get(sessionId);
    if (session === undefined) {
      return {
        problem: `Card ${card.key} names session ${sessionId} in ranBefore, which does not exist or is not the owner's`,
      };
    }
    if (session.agentId !== card.owner) {
      return {
        problem: `Card ${card.key}'s owner is agent ${card.owner}, but session ${sessionId} ran as agent ${session.agentId ?? 'none'}: name only sessions of the owner`,
      };
    }
    if (!dispatched.has(sessionId)) {
      return {
        problem: `Session ${sessionId} (card ${card.key}) is not in your dispatch tree: name only sessions you dispatched, directly or through the agents you lead`,
      };
    }
    const why = runsProblem(sessionId, runsBySession.get(sessionId) ?? []);
    if (why !== null) return { problem: `Card ${card.key}: ${why}` };
  }
  const evidence = await evidenceOf(caller, ranBefore.evidence, transaction);
  if ('problem' in evidence) return { problem: `Card ${card.key}: ${evidence.problem}` };
  const runs = ranBefore.sessionIds.flatMap((sessionId) => runsBySession.get(sessionId) ?? []);
  const started = runs.map((run) => run.startedAt.getTime());
  const ended = runs.map((run) => (run.endedAt ?? run.startedAt).getTime());
  return {
    span: {
      sessionIds: ranBefore.sessionIds,
      startedAt: new Date(Math.min(...started)),
      finishedAt: new Date(Math.max(...ended)),
      evidence: evidence.sha,
    },
  };
};

/*
 * Reads every ranBefore card of `cards` (see the header). O(c * s) reads for c ranBefore cards of s
 * sessions, plus one git read per card.
 */
export const readRanBefore = async (
  caller: Caller,
  cards: ReadonlyArray<CardPlan>,
  transaction: Transaction | null = null,
): Promise<RanBeforeRead> => {
  const named = cards.filter((card) => card.ranBefore !== undefined);
  const sessionIds = [...new Set(named.flatMap((card) => card.ranBefore?.sessionIds ?? []))];
  const spans = new Map<string, RanBeforeSpan>();
  if (named.length === 0) return { spans };
  const sessions = new Map(
    (
      await Session.findAll({
        where: { userId: caller.userId, id: { [Op.in]: sessionIds } },
        transaction,
      })
    ).map((session) => [session.id, session]),
  );
  const runsBySession = new Map<string, Array<Run>>();
  const runs = await Run.findAll({
    where: { userId: caller.userId, sessionId: { [Op.in]: sessionIds } },
    transaction,
  });
  for (const run of runs) {
    runsBySession.set(run.sessionId, [...(runsBySession.get(run.sessionId) ?? []), run]);
  }
  const dispatched = await dispatchedBy(caller, sessionIds, transaction);
  for (const card of named) {
    const read = await spanOf(caller, card, { sessions, runsBySession, dispatched, transaction });
    if ('problem' in read) return read;
    spans.set(card.key, read.span);
  }
  return { spans };
};
