import type { TaskDetailView, TaskStatus, TaskView } from '../../../../shared/validation/Board';
import type { CheckResult } from '../../../../shared/validation/Checks';
import { checkOutputBlock, fenced } from '../../board/checks';

/*
 * How the board's cards read to an agent (read_board, read_task and the board writes): the meaning
 * of each status, and one line per card. Short and exact, since a model reads every word.
 */

const MEANING: Record<TaskStatus, string> = {
  backlog:
    'not scheduled. Only a lead or an agent holding a backlog grant moves it on, to queued or cancelled',
  queued: 'ready to start. The agent it is assigned to starts it with accept_task',
  inProgress: 'being worked on by the agent that accepted it',
  needsReview: 'finished and waiting for a reviewer',
  inReview: 'being reviewed',
  blocked:
    'stopped. blockedBy lead: a lead agent unblocks it. blockedBy patrick: it waits on the owner',
  parked: 'held until its trigger fires, then it returns to backlog',
  done: 'finished',
  cancelled: 'dropped on purpose',
};

const ORDER: ReadonlyArray<TaskStatus> = [
  'backlog',
  'queued',
  'inProgress',
  'needsReview',
  'inReview',
  'blocked',
  'parked',
  'done',
  'cancelled',
];

// The statuses in `shown`, each with its meaning, and a note on the ones the caller may move out of.
export const statusLegend = (
  shown: ReadonlyArray<TaskStatus>,
  granted: ReadonlyArray<TaskStatus>,
): string => {
  const wanted = ORDER.filter((status) => shown.includes(status) || granted.includes(status));
  return [
    'Statuses:',
    ...wanted.map(
      (status) =>
        `- ${status}: ${MEANING[status]}${granted.includes(status) ? ' (you may move cards out of it)' : ''}`,
    ),
  ].join('\n');
};

// "#4 (done)": a card by number and status.
export const refText = ({ id, status }: { id: number; status: TaskStatus }): string =>
  `#${id} (${status})`;

// One card on one line, for the board's list.
export const cardLine = (task: TaskView, statusOf: ReadonlyMap<number, TaskStatus>): string => {
  const parts = [
    `#${task.id} ${task.status} "${task.title}"`,
    task.assignedAgent === null ? 'unassigned' : `agent ${task.assignedAgent.name}`,
    ...(task.planId === null ? [] : [`plan ${task.planId}`]),
    ...(task.projectId === null ? [] : [`project ${task.projectId}`]),
    ...(task.dependsOn.length === 0
      ? []
      : [
          `waits on ${task.dependsOn
            .map((id) => {
              const status = statusOf.get(id);
              return status === undefined ? `#${id}` : refText({ id, status });
            })
            .join(', ')}`,
        ]),
    ...(task.status === 'blocked' ? [`blocked on ${task.blockedBy ?? 'lead'}`] : []),
    ...(task.dependencyFlag ? ['a dependency was reopened'] : []),
    `version ${task.version}`,
  ];
  return `- ${parts.join(' | ')}`;
};

// What a card's trigger waits for, with its note when it has one.
const triggerLine = (task: TaskView): string => {
  const note = task.triggerText === null ? '' : ` (${task.triggerText})`;
  if (task.triggerKind === 'cardDone') {
    return `card #${task.triggerTaskId ?? '?'} reaches done${note}`;
  }
  if (task.triggerKind === 'date') return `the time ${task.triggerAt ?? '?'} comes${note}`;
  if (task.triggerKind === 'fileChange') {
    return `a commit touching ${task.triggerPath ?? '?'} lands on the project's main branch${note}`;
  }
  return task.triggerText ?? '';
};

const outcomeText = (result: CheckResult): string => {
  if (result.timedOut) return `timed out after ${result.durationMs} ms`;
  if (result.exitCode === null) return `ended by ${result.signal ?? 'a signal'}`;
  return `exit ${result.exitCode}, ${result.durationMs} ms`;
};

const resultText = (result: CheckResult): string => {
  const outcome = outcomeText(result);
  const failed = result.timedOut || result.exitCode !== 0;
  return [
    `- ${result.run}: ${failed ? 'FAILED, ' : 'passed, '}${outcome}`,
    ...(failed ? [checkOutputBlock(result.run, result.tail)] : []),
  ].join('\n');
};

// What proves the card done, and how its latest run went (read_task).
export const checksText = (task: TaskDetailView): Array<string> => {
  const run = task.latestRun;
  return [
    ...(task.highRisk
      ? [
          `High-risk${task.highRiskReason === null ? '' : `: ${task.highRiskReason}`}. A passing check run waits on the owner's approval before done.`,
        ]
      : []),
    ...(task.checks.length === 0
      ? []
      : [
          'Acceptance checks (the hub runs the commands when the card is moved to done; only a lead of its assignee or the owner changes them):',
          ...task.checks.map((check) =>
            check.kind === 'command' ? `- run: ${check.run ?? ''}` : `- look: ${check.what ?? ''}`,
          ),
        ]),
    ...(run === null
      ? []
      : [
          `Latest check run #${run.id}: ${run.status}${run.tree === null ? '' : ` on tree ${run.tree.slice(0, 12)}`}, started ${run.startedAt}${run.finishedAt === null ? '' : `, finished ${run.finishedAt}`}${run.error === null ? '' : `. Could not run: ${run.error}`}`,
          ...run.results.map(resultText),
        ]),
  ];
};

const BRIEF_STATE: Record<NonNullable<TaskDetailView['backbrief']>['state'], string> = {
  logged: 'logged, nothing waited on it',
  waiting: "waiting for the leader's answer, the card blocked on them",
  approved: 'approved by the leader',
  rejected: 'rejected by the leader, the card sent back to queued',
  cancelled: 'answered by the leader cancelling the card',
  withdrawn: 'withdrawn, the card left the wait with no answer reaching its worker',
};

// The card's latest backbrief, the worker's words fenced and labelled as theirs (read_task).
export const backbriefText = (task: TaskDetailView): Array<string> => {
  const brief = task.backbrief;
  if (brief === null) return [];
  return [
    `Latest backbrief, by agentId ${brief.agentId} (session ${brief.sessionId}) at ${brief.at}: ${BRIEF_STATE[brief.state]}.`,
    "Confirmation (the worker's own words):",
    fenced(brief.confirmation),
    "Backbrief (the worker's own words):",
    fenced(brief.backbrief),
    ...(brief.ambiguities.length === 0
      ? ['Ambiguities: none listed.']
      : [
          "Ambiguities (the worker's own words):",
          fenced(brief.ambiguities.map((item) => `- ${item}`).join('\n')),
        ]),
  ];
};

// A card in full, without its notes, checklist or history (read_task adds those).
export const cardHeader = (task: TaskView): Array<string> => [
  `#${task.id} "${task.title}"`,
  `Status: ${task.status}${task.status === 'blocked' ? ` (blocked on ${task.blockedBy ?? 'lead'}: ${task.blockedReason ?? 'no reason given'})` : ''}`,
  `Version: ${task.version}`,
  `Assigned to: ${task.assignedAgent === null ? 'nobody' : `${task.assignedAgent.name} (agentId ${task.assignedAgent.id})`}`,
  `Project: ${task.projectId ?? 'none'}   Plan: ${task.planId ?? 'none'}`,
  ...(task.exitTest === null || task.checks.length > 0 ? [] : [`Exit test: ${task.exitTest}`]),
  ...(task.links.length === 0 ? [] : [`Links: ${task.links.join(', ')}`]),
  ...(task.triggerKind === null
    ? []
    : [`Trigger: ${triggerLine(task)}${task.triggerFiredAt === null ? '' : ' (fired)'}`]),
  ...(task.dependencyFlag
    ? ['A dependency fell back below the gate after this card was accepted.']
    : []),
];
