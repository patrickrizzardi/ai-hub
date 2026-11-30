import BoardPlan from '../../database/models/BoardPlan';
import Project from '../../database/models/Project';
import Task from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import type { Understanding } from '../../../shared/validation/Board';
import { isSha, shortSha } from '../git/git';
import { repoGit } from '../git/repoGit';
import { repoPath } from '../worktrees/paths';
import { escapePromptText, neutralizePromptTags } from '../notes/promptText';
import { spikeOf } from './spike';
import { pathMatcher, readable, tipOf } from './triggers';
import { assertSees } from './visibility';
import { inBoardTransaction, lockTask, taskConflict } from './write';
import type { MoveActor } from './permission';

/*
 * What a worker is handed when it accepts a card, and what it says back (accept_task and
 * report_understanding, claude/tools/boardMoves.ts).
 *
 * Grounding (groundingOf): the card itself (title, notes, exit test, links), the intent of its plan
 * word for word and of the plans above it, whose intent it carries, the citations that changed since
 * the card was filed, and for a spike its time box and fallback. The links of a card are its
 * citations and are trusted; the worker re-reads only the paths this lists as changed.
 *
 * Citation freshness: planning stamps each card it files with the commit the project's default
 * branch was on (tasks.baseCommit, migration 81; projectTip reads it, never throwing). On accept the
 * cited paths are matched against the paths that differ between that commit and the branch's tip now,
 * in the project's hub repository (triggers.ts pathMatcher: a cited folder matches everything under
 * it). A card with no stamp, no project, a project whose repository the hub cannot read, or a git
 * failure gets one line saying the citations were not checked; the accept never fails over it.
 *
 * Understanding (recordUnderstanding): the worker's restatement and unclear list as a history line of
 * the card (a TaskEvent from inProgress to inProgress, which changes no status), where the card's
 * leader reads it on the board. The call returns at once and nothing waits on an answer; messaging
 * the worker's dispatcher about the unclear points is the session layer's (sessions/hubBoard.ts).
 */

// Whom the unclear points of a report_understanding reached: nobody (none were unclear), the
// session that dispatched the worker, nobody (the owner started the session) or nobody (the
// dispatcher's session could not take the message).
export type UnderstandingTold = 'nobody needed' | 'dispatcher' | 'no dispatcher' | 'not delivered';

// The commit the project's default branch is on in the hub's repository, or null when the card has
// no project, the project's repository is not one the hub reads, it has no commit, or git fails.
export const projectTip = async (
  userId: number,
  projectId: number | null,
): Promise<string | null> => {
  if (projectId === null) return null;
  try {
    const project = await Project.findOne({
      attributes: ['id', 'status', 'githubUrl', 'hubCheckout'],
      where: { id: projectId, userId },
    });
    if (project === null || !readable(project)) return null;
    const tip = await tipOf(project);
    return tip !== null && isSha(tip) ? tip : null;
  } catch (error) {
    console.error(`Reading the tip of project ${projectId} failed`, error);
    return null;
  }
};

const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i;

/*
 * The repository path a link cites, or null for a link that cites none (a URL, an absolute path, one
 * that climbs out of the repository). A trailing :line, :line-line or :line:column and a #anchor are
 * dropped: `server/a.ts:12-30` cites server/a.ts.
 */
export const citedPath = (link: string): string | null => {
  const text = link.trim();
  if (URL_LIKE.test(text)) return null;
  const path = text
    .replace(/#.*$/, '')
    .replace(/:\d+(?:-\d+)?(?::\d+)?$/, '')
    .replace(/^\.\//, '');
  if (path === '' || path.startsWith('/') || path.split('/').includes('..')) return null;
  return path;
};

// The citation line of the grounding: null when the card cites no repository path.
const freshnessOf = async (userId: number, task: Task): Promise<string | null> => {
  const cited = [...new Set(task.links.flatMap((link) => citedPath(link) ?? []))];
  if (cited.length === 0) return null;
  const unchecked = (why: string): string =>
    `Citation freshness not checked: ${why}. Treat the citations as unchecked and carry on.`;
  if (task.baseCommit === null) return unchecked('the card was not stamped with a filing commit');
  if (task.projectId === null) return unchecked('the card has no project');
  const project = await Project.findOne({
    attributes: ['id', 'status', 'githubUrl', 'hubCheckout'],
    where: { id: task.projectId, userId },
  });
  if (project === null || !readable(project)) {
    return unchecked("the hub has no checkout of the card's project to compare");
  }
  try {
    const tip = await tipOf(project);
    if (tip === null || !isSha(tip)) return unchecked("the project's default branch has no commit");
    const span = `${shortSha(task.baseCommit)}..${shortSha(tip)}`;
    if (tip === task.baseCommit) {
      return `No cited path changed since the card was filed (${span}).`;
    }
    const changed = await repoGit.changedPaths(repoPath(project.id), task.baseCommit, tip);
    if (!changed.complete) {
      return `So many files changed since the card was filed (${span}) that the list was cut: re-read every cited path.`;
    }
    const hits = cited.filter((path) => {
      const matches = pathMatcher(path);
      return changed.paths.some((file) => matches(file));
    });
    return hits.length === 0
      ? `No cited path changed since the card was filed (${span}).`
      : `Re-read these cited paths, changed since the card was filed (${span}): ${hits.join(', ')}.`;
  } catch (error) {
    console.error(`Comparing the citations of card ${task.id} failed`, error);
    return unchecked('git could not compare the commits');
  }
};

// The longest chain of parent plans the grounding follows.
const PARENT_DEPTH = 5;

const quoted = (text: string): string =>
  text === ''
    ? '(none recorded)'
    : text
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');

// The intent of the card's plan and of the plans above it, each word for word.
const intentOf = async (userId: number, planId: number): Promise<Array<string>> => {
  const lines: Array<string> = [];
  const seen = new Set<number>();
  let next: number | null = planId;
  for (let depth = 0; next !== null && depth <= PARENT_DEPTH && !seen.has(next); depth += 1) {
    seen.add(next);
    const plan: BoardPlan | null = await BoardPlan.findOne({ where: { id: next, userId } });
    if (plan === null) break;
    lines.push(
      depth === 0
        ? `Intent of plan #${plan.id} "${escapePromptText(plan.title)}", word for word:`
        : `Intent of parent plan #${plan.id} "${escapePromptText(plan.title)}", which this plan carries, word for word:`,
      quoted(neutralizePromptTags(plan.paragraphs?.intent ?? '')),
    );
    next = plan.parentPlanId;
  }
  return lines;
};

const spikeLine = (notes: string): Array<string> => {
  const spike = spikeOf(notes);
  if (spike === null) return [];
  const box =
    spike.timeBoxMinutes === null
      ? 'No time box is recorded in the notes.'
      : `Time box: ${spike.timeBoxMinutes} minutes. When it runs out, stop and apply the fallback: ${neutralizePromptTags(spike.fallback ?? '(none recorded)')}.`;
  return [
    `This is a spike. Predicted answer, written before it started: ${neutralizePromptTags(spike.predicted)}`,
    box,
    'Finish with one claim per exit question: the criterion is the question, the evidence is your finding.',
  ];
};

// Everything accept_task hands the worker for the card, as text. The card has been accepted.
export const groundingOf = async (userId: number, taskId: number): Promise<string> => {
  const task = await Task.findOne({ where: { id: taskId, userId } });
  if (task === null) return '';
  const freshness = await freshnessOf(userId, task);
  const intent = task.planId === null ? [] : await intentOf(userId, task.planId);
  return [
    `Card #${task.id}: ${escapePromptText(task.title)}`,
    `Notes:\n${task.notes === '' ? '(empty)' : neutralizePromptTags(task.notes)}`,
    task.exitTest === null || task.exitTest.trim() === ''
      ? 'Done criteria (exit test): none, so finishing needs no claims.'
      : `Done criteria (exit test):\n${neutralizePromptTags(task.exitTest)}`,
    ...(task.links.length === 0
      ? []
      : [
          `Citations (links):\n${task.links.map((link) => `- ${escapePromptText(link)}`).join('\n')}\nThese citations are trusted: do not re-read them to check the card.${freshness === null ? '' : ' Re-read only the ones listed as changed below.'}`,
        ]),
    ...(freshness === null ? [] : [freshness]),
    ...intent,
    ...spikeLine(task.notes),
  ].join('\n');
};

/*
 * report_understanding: writes the worker's restatement and unclear points as a history line of the
 * card. Only the agent the card is assigned to may, and only while the card is inProgress (it is
 * called right after accept_task). Answers the card's number and title.
 */
export const recordUnderstanding = async (
  userId: number,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  taskId: number,
  input: Understanding,
): Promise<{ id: number; title: string }> =>
  inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    await assertSees(userId, actor.agentId, taskId, actor.sessionId);
    if (task.status !== 'inProgress' || task.assignedAgentId !== actor.agentId) {
      throw await taskConflict(
        write,
        task,
        'Only the agent a card is assigned to reports its understanding, and only while the card is inProgress',
      );
    }
    await TaskEvent.create(
      {
        taskId,
        userId,
        fromStatus: 'inProgress',
        toStatus: 'inProgress',
        actorKind: 'agent',
        actorAgentId: actor.agentId,
        actorSessionId: actor.sessionId,
        note: [
          `Understood: ${input.restatement}`,
          input.unclear.length === 0
            ? 'Unclear: nothing'
            : `Unclear: ${input.unclear.map((item, index) => `${index + 1}. ${item}`).join(' ')}`,
        ].join('\n'),
      },
      { transaction: write.transaction },
    );
    return { id: task.id, title: task.title };
  });
