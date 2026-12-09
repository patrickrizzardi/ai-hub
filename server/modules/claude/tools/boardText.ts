import type { BlockedBy, TaskStatus, TaskView } from '../../../../shared/validation/Board';
import { spikeOf } from '../../board/spike';
import { escapePromptText, neutralizePromptTags } from '../../notes/promptText';

/*
 * How the board's cards read to an agent (read_board, read_task and the board writes): the meaning
 * of each status, and one line per card. Short and exact, since a model reads every word.
 */

export const toolBlockedBy = ['lead', 'owner'] as const;

export type ToolBlockedBy = (typeof toolBlockedBy)[number];

export const storedBlockedBy = (value: ToolBlockedBy): BlockedBy =>
  value === 'owner' ? 'patrick' : value;

export const blockerName = (value: BlockedBy | null): ToolBlockedBy =>
  value === 'patrick' ? 'owner' : 'lead';

const MEANING: Record<TaskStatus, string> = {
  backlog:
    'not scheduled. Only a lead or an agent holding a backlog grant moves it on, to queued or cancelled',
  queued: 'ready to start. The agent it is assigned to starts it with accept_task',
  inProgress: 'being worked on by the agent that accepted it',
  needsReview: 'finished and waiting for a reviewer',
  inReview: 'being reviewed',
  blocked:
    'stopped. Blocked on lead: a lead agent unblocks it. Blocked on owner: only the owner moves it out',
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
    `#${task.id} ${task.status} "${escapePromptText(task.title)}"`,
    task.assignedAgent === null
      ? 'unassigned'
      : `agent ${escapePromptText(task.assignedAgent.name)}`,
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
    ...(task.status === 'blocked' ? [`blocked on ${blockerName(task.blockedBy)}`] : []),
    ...(task.dependencyFlag ? ['a dependency was reopened'] : []),
    `version ${task.version}`,
  ];
  return `- ${parts.join(' | ')}`;
};

// What a card's trigger waits for, with its note when it has one.
const triggerLine = (task: TaskView): string => {
  const note = task.triggerText === null ? '' : ` (${escapePromptText(task.triggerText)})`;
  if (task.triggerKind === 'cardDone') {
    return `card #${task.triggerTaskId ?? '?'} reaches done${note}`;
  }
  if (task.triggerKind === 'date') return `the time ${task.triggerAt ?? '?'} comes${note}`;
  if (task.triggerKind === 'fileChange') {
    return `a commit touching ${escapePromptText(task.triggerPath ?? '?')} lands on the project's main branch${note}`;
  }
  return escapePromptText(task.triggerText ?? '');
};

// A card in full, without its notes, checklist or history (read_task adds those).
export const cardHeader = (task: TaskView): Array<string> => [
  `#${task.id} "${escapePromptText(task.title)}"`,
  `Status: ${task.status}${task.status === 'blocked' ? ` (blocked on ${blockerName(task.blockedBy)}: ${escapePromptText(task.blockedReason ?? 'no reason given')})` : ''}`,
  `Version: ${task.version}`,
  `Assigned to: ${task.assignedAgent === null ? 'nobody' : `${escapePromptText(task.assignedAgent.name)} (agentId ${task.assignedAgent.id})`}`,
  `Project: ${task.projectId ?? 'none'}   Plan: ${task.planId ?? 'none'}`,
  ...(task.exitTest === null ? [] : [`Exit test: ${neutralizePromptTags(task.exitTest)}`]),
  ...(task.links.length === 0 ? [] : [`Links: ${task.links.map(escapePromptText).join(', ')}`]),
  ...(task.triggerKind === null
    ? []
    : [`Trigger: ${triggerLine(task)}${task.triggerFiredAt === null ? '' : ' (fired)'}`]),
  ...(task.dependencyFlag
    ? ['A dependency fell back below the gate after this card was accepted.']
    : []),
];

/*
 * The claims a worker finished the card with, each criterion with where its proof lives, and a blank
 * line after; nothing for a card with none. A spike's claims are its findings, shown under the
 * prediction its notes recorded before it started.
 */
export const claimLines = (task: TaskView): Array<string> => {
  const spike = spikeOf(task.notes);
  if (task.claims === null || task.claims.length === 0) return [];
  return [
    ...(spike === null
      ? []
      : [`Predicted (before the spike started): ${neutralizePromptTags(spike.predicted)}`]),
    spike === null ? 'Claims:' : 'Findings:',
    ...task.claims.map(
      (claim) =>
        `- ${neutralizePromptTags(claim.criterion)}: ${neutralizePromptTags(claim.evidence)}`,
    ),
    '',
  ];
};
