import type { Decision } from '../../../shared/validation/Board';
import { escapePromptText } from '../notes';
import { endSentence } from '../claude';
import { HUB_SENDER_LINE, hubBlock } from './hubMessage';

export type BoardWakeLine = {
  id: number;
  title: string;
  via: string;
  by: string;
} & (
  | { kind: 'moved'; from: string; to: string; reason: string | null }
  | { kind: 'flagged'; dependencyId: number; dependencyStatus: string }
);

const wakeLineText = (line: BoardWakeLine): string => {
  const card = `Card #${line.id} "${escapePromptText(line.title)}"`;
  const through = line.via === 'card' ? 'you watch the card' : `you watch ${line.via}`;
  return line.kind === 'moved'
    ? `${card} moved from ${line.from} to ${line.to}, by ${line.by}. Reason: ${line.reason === null ? 'none given.' : endSentence(escapePromptText(line.reason))} (${through})`
    : `${card} is flagged: card #${line.dependencyId}, which it depends on, fell back to ${line.dependencyStatus}, moved by ${line.by}. Its own status is unchanged. (${through})`;
};

const answerText = (answer: {
  id: number;
  title: string;
  reason: string | null;
  decision: Decision | null;
  note: string | null;
}): string => {
  if (answer.decision === 'approved') {
    return `The owner approved #${answer.id} ${escapePromptText(answer.title)}.`;
  }
  if (answer.decision === 'rejected') {
    return `The owner rejected #${answer.id} ${escapePromptText(answer.title)}: ${endSentence(escapePromptText(answer.note ?? ''))}`;
  }
  return `The user answered card #${answer.id} "${escapePromptText(answer.title)}", which you blocked on them. Their answer: ${answer.reason === null ? 'none given.' : endSentence(escapePromptText(answer.reason))}`;
};

export const boardAnswerMessage = (answer: {
  id: number;
  title: string;
  to: string;
  reason: string | null;
  decision: Decision | null;
  note: string | null;
  handedBack: boolean;
}): string =>
  hubBlock(
    `${answerText(answer)} The card is now ${answer.to}.${answer.handedBack ? ' You hold it again.' : ''} ${HUB_SENDER_LINE}`,
  );

export const cardReassignedMessage = (card: {
  id: number;
  title: string;
  assignee: string | null;
  by: string;
}): string =>
  hubBlock(
    `Card #${card.id} "${escapePromptText(card.title)}" was reassigned to ${card.assignee ?? 'nobody'} by ${card.by} and is back in queued. You no longer hold it: stop work on it and do not move it. ${HUB_SENDER_LINE}`,
  );

const BOARD_WAKE_INTRO = `A task board card you watch changed. ${HUB_SENDER_LINE}`;

const BOARD_WAKE_GUIDANCE =
  'read_task shows a card whole. unwatch stops these messages for a card or a plan.';

export const boardWakeMessage = (lines: ReadonlyArray<BoardWakeLine>): string =>
  hubBlock(BOARD_WAKE_INTRO, ...lines.map(wakeLineText), BOARD_WAKE_GUIDANCE);

export const planWakeMessage = (plan: {
  id: number;
  title: string;
  status: string;
  by: string;
}): string =>
  hubBlock(
    `Plan #${plan.id} "${escapePromptText(plan.title)}", which you watch, is now ${plan.status}, moved by ${plan.by}. ${HUB_SENDER_LINE}`,
    'unwatch stops these messages for the plan.',
  );

export const aarWakeMessage = (
  plan: { id: number; title: string },
  packWithQuestions: string,
): string =>
  hubBlock(
    `Every card of plan #${plan.id} "${escapePromptText(plan.title)}", which your planning session made, is now done or cancelled, so its after action review begins. ${HUB_SENDER_LINE}`,
    ...packWithQuestions.split('\n'),
    'After submit_aar, record_lesson records lessons from the review, each naming the review item it answers with aarItem.',
  );

export const heldPlanWakeMessage = (
  plan: { id: number; title: string; status: string; by: string },
  planSessionIds: ReadonlyArray<number>,
): string =>
  hubBlock(
    `Plan #${plan.id} "${escapePromptText(plan.title)}", which the commit of your planning session${planSessionIds.length === 1 ? '' : 's'} ${planSessionIds.join(', ')} waited on, is now ${plan.status}, moved by ${plan.by}. ${HUB_SENDER_LINE}`,
    `Call plan_status with planSessionId ${planSessionIds.length === 1 ? String(planSessionIds[0]) : 'each of them'} to commit; a commit that still waits on another plan stays held, and you are woken again when that one finishes.`,
  );

export const understandingMessage = (report: {
  id: number;
  title: string;
  sessionId: string;
  restatement: string;
  unclear: ReadonlyArray<string>;
}): string =>
  hubBlock(
    `The agent you dispatched on card #${report.id} "${escapePromptText(report.title)}" (session ${report.sessionId}) restated the card and listed what it could not settle. It is working on it and does not wait for you. ${HUB_SENDER_LINE}`,
    `Restated: ${report.restatement}`,
    'Unclear:',
    ...report.unclear.map((item, index) => `${index + 1}. ${item}`),
    `To answer, send to sessionId ${report.sessionId} with dispatch_agent. To change the card itself, use update_task.`,
  );

export const endOfTaskMessage = (cards: ReadonlyArray<{ id: number; title: string }>): string =>
  hubBlock(
    `Your run ended while you still hold ${cards.map((card) => `card #${card.id} "${escapePromptText(card.title)}"`).join(', ')} in inProgress. ${HUB_SENDER_LINE}`,
    'Set its status now with move_task: needsReview when the work is ready for review, done when it is finished, or blocked with a reason when you cannot go on. If your run ends again with the card still inProgress, the hub moves it to blocked for your lead.',
  );

export const openStepsMessage = (
  cards: ReadonlyArray<{
    id: number;
    title: string;
    steps: ReadonlyArray<{ stepId: number; text: string }>;
  }>,
): string =>
  hubBlock(
    `You just landed work, and a card you hold still has unticked steps. The owner watches the ticks to see work happen. ${HUB_SENDER_LINE}`,
    ...cards.flatMap((card) => [
      `Card #${card.id} "${escapePromptText(card.title)}", open steps:`,
      ...card.steps.map((step) => `- stepId ${step.stepId}: ${escapePromptText(step.text)}`),
    ]),
    'Tick each step you have finished with update_task tickSteps. Steps still to do stay open; nothing is stopped.',
  );
