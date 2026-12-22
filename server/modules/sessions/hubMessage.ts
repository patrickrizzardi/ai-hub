import type { Decision } from '../../../shared/validation/Board';
import type { SshUntil } from '../../../shared/validation/SshAccess';
import { escapePromptText } from '../notes/promptText';
import { PROMPT_TAGS } from '../../../shared/utils/promptTags';
import { questionText, reportText } from '../claude/tools/agentReportText';
import { endSentence } from '../claude/tools/contract';
import type { AgentReport, AskedQuestion, SshAnswer } from '../claude/tools/contract';
import { sshAnswerText } from '../claude/tools/ssh';

/*
 * The messages the hub itself sends an agent, each one delimited block that says it is the hub's
 * and not the user's.
 *
 * The wake-up (sessions/reports.ts), when a session the agent dispatched has finished and it was
 * not waiting for it: the session's report, the same text wait_for_agents gives, and a line on
 * what to do next. When that session's context is large the report carries the hub's note on it
 * (claude/tools/contract.ts reportText). It is delivered like any message to the agent, starting a
 * run when the agent is idle and going into its running run otherwise. A back brief's wake-up says that is what it is and
 * leaves the next step to the report's own approve-or-addendum line (claude/tools/contract.ts). The
 * back brief messages and the nudges are described below.
 *
 * A transcript shows each flagged as the hub's (transcript.ts, withoutHubMessage). A message is
 * taken for the hub's when its whole text is one such block; a user who types one in that exact
 * shape sees their own message flagged in their own transcript, and the agent reads the same text
 * either way. Every block is built by hubBlock, which removes hub-message tags from everything put
 * inside it, so text an agent, a check or the user wrote cannot end the block or forge one.
 */

const OPEN = `<${PROMPT_TAGS.hubMessage}>`;
const CLOSE = `</${PROMPT_TAGS.hubMessage}>`;

// Text with every hub-message tag removed, closed or not (`<hub-message`, `</hub-message` with
// whatever follows on its line up to a `>`), again until none is left, so a tag cannot be rebuilt
// from the pieces around a removed one, nor finished by the hub's own closing tag on the next line.
const inert = (text: string): string => {
  let result = text;
  for (let previous = ''; previous !== result;) {
    previous = result;
    result = result.replaceAll(/<\s*\/?\s*hub-message\b[^<>\n]*>?/gi, '');
  }
  return result;
};

/*
 * The one builder of a hub block: its lines between the tags, each with hub-message tags removed
 * (inert). The hub's own text has none, so only what an agent, a check or the user wrote (a
 * report, a card's title or reason, a check's output, a note) changes: none of it can close the
 * block early or open one of its own, so nothing inside reads as the hub's words but the hub's.
 */
const hubBlock = (...lines: ReadonlyArray<string>): string =>
  [OPEN, ...lines.map(inert), CLOSE].join('\n');

export const WAKE_UP_INTRO =
  'An agent you dispatched has finished its work. This message is from the hub, not from the user.';

export const WAKE_UP_GUIDANCE =
  'To follow up on the same job, send to this sessionId with dispatch_agent: the agent keeps its memory of what it did. For a new job, or when the report says its context is large, dispatch a fresh agent instead: it starts lean.';

export const BACK_BRIEF_WAKE_UP_INTRO =
  'An agent you dispatched has sent its back brief. This message is from the hub, not from the user.';

export const wakeUpMessage = (report: AgentReport): string =>
  report.backBrief
    ? hubBlock(BACK_BRIEF_WAKE_UP_INTRO, reportText(report))
    : hubBlock(WAKE_UP_INTRO, reportText(report), WAKE_UP_GUIDANCE);

/*
 * The back brief (hubOps.ts): a delegate dispatched along a delegate line whose back brief switch
 * is on starts in brief mode, and its first message is the hub's block saying what to do, then its
 * dispatcher's task as it was written. A message to it while it is still in brief mode is an
 * addendum: the hub's block, then the dispatcher's text. The approval turns it to work and opens
 * with the hub's block, then the dispatcher's text when it gave one.
 */
export const backBriefMessage = (task: string): string =>
  [
    hubBlock(
      'This is a back brief. The agent that dispatched you sent the task below. This message is from the hub, not from the user.',
      'Do NOT start the work. Restate the task in your own words, say how you will carry it out and what you will check, and list your assumptions and any questions. Until your dispatcher approves, only Read, Grep and Glob run. Then stop: your dispatcher will approve your plan or send an addendum.',
    ),
    task,
  ].join('\n\n');

export const addendumMessage = (text: string): string =>
  [
    hubBlock(
      'The agent that dispatched you sent an addendum to your task, below, instead of approving your back brief. This message is from the hub, not from the user.',
      'Do NOT start the work yet. Brief again: restate the task with the addendum folded in, say how you will carry it out and what you will check, and list your assumptions and any questions. Then stop and wait for approval.',
    ),
    text,
  ].join('\n\n');

export const APPROVAL_TEXT =
  'Approved. Start the work. Your dispatcher approved your back brief, so every tool you have now runs. This message is from the hub, not from the user.';

export const approvalMessage = (text: string): string => {
  const block = hubBlock(APPROVAL_TEXT);
  return text.trim() === '' ? block : [block, text].join('\n\n');
};

/*
 * The first message of a consultant (consult_agent, hubOps.ts): the hub's block saying what the
 * session is, who asked and what to do, then the asking agent's question as it wrote it. The block
 * says whether the consultant can read a project (hasProject) or has none and only the question. Later
 * questions to the same consultant arrive as they were written.
 */
export const consultMessage = (
  asker: { name: string; sessionId: string; hasProject: boolean },
  question: string,
): string =>
  [
    hubBlock(
      `You are a read-only consultant. The agent ${escapePromptText(asker.name)} (session ${asker.sessionId}) asks you the question below. This message is from the hub, not from the user.`,
      asker.hasProject
        ? 'You can read the project with Read, Grep and Glob. Nothing else runs: you cannot change files, run commands or start other agents. Answer the question, then stop.'
        : 'You have no project files: you work in an empty folder, so the question below holds everything you are given. Nothing runs but Read, Grep and Glob, and you cannot change files, run commands or start other agents. Answer from what the question says and what you know. If something you need is missing, say exactly what in your answer: the agent can ask you again in this same session with more. Then stop.',
    ),
    question,
  ].join('\n\n');

const ATTACHED_TO_QUESTION =
  "The agent sent images or files with its question; they are attached to this message, each with its id in the <attachments> block. To pass one on, give its id in dispatch_agent's attachmentIds, or in answer_agent's attachmentIds to send it back with your answer.";

const ATTACHMENTS_LOST_IN_HAND_OFF =
  'The agent sent images or files with this question, but they could not be carried over to you in the hand-off. Say so in your answer, or ask the agent to send them again.';

const QUESTION_INTRO =
  'An agent you dispatched asks you a question. This message is from the hub, not from the user.';

export const QUESTION_FIXED_TEXT = hubBlock(QUESTION_INTRO);

/*
 * A question an agent the receiver dispatched asked it (ask_agent, hubOps.ts), sent when the
 * receiver was not in a wait that could return it: the same text wait_for_agents gives.
 */
export const questionMessage = (
  question: AskedQuestion,
  attachments: 'none' | 'attached' | 'lost' = 'none',
): string =>
  hubBlock(
    QUESTION_INTRO,
    questionText(question),
    ...(attachments === 'attached' ? [ATTACHED_TO_QUESTION] : []),
    ...(attachments === 'lost' ? [ATTACHMENTS_LOST_IN_HAND_OFF] : []),
  );

/*
 * The attachments an agent sent with its answer to a question (answer_agent, hubOps.ts). The answer
 * itself is the result of the asker's ask_agent call; this message, which rides the attachments,
 * arrives right after it. The sender's name is an agent definition's and goes through hubBlock.
 */
export const answerAttachmentsMessage = (sender: { name: string; sessionId: string }): string =>
  hubBlock(
    `The agent ${escapePromptText(sender.name)} (session ${sender.sessionId}) sent images or files with its answer to your question; they are attached to this message, each with its id in the <attachments> block. This message is from the hub, not from the user.`,
    "To pass one on, give its id in dispatch_agent's attachmentIds, or call forward_file or forward_image with it to send it to the agent that dispatched you or to the owner's main chat.",
  );

/*
 * An image another session's agent forwarded with forward_image (hubForward.ts): the sender's
 * agent name and session, which are the image's tag and live in the message so they stay when the
 * sender's session is deleted, the new image's id (the one the receiver passes on), and a line on
 * passing it on. The image rides in this message (images/forward.ts). The name is an agent
 * definition's, written by the owner, and goes through hubBlock like any text put in a block.
 */
export const forwardedImageMessage = (
  sender: { name: string; sessionId: string },
  imageId: string,
): string =>
  hubBlock(
    `The agent ${escapePromptText(sender.name)} (session ${sender.sessionId}) forwarded you an image (image ${imageId}), attached to this message. This message is from the hub, not from the user.`,
    'To pass an image you hold, one you shared or one forwarded to you, on to the agent that dispatched you or to the owner\'s main chat, call forward_image with its imageId and to ("dispatcher" or "owner").',
  );

// The hub's note on a file passed up the chain, which rides in the message (images/pass.ts).
export const forwardedFileMessage = (
  sender: { name: string; sessionId: string },
  fileId: string,
): string =>
  hubBlock(
    `The agent ${escapePromptText(sender.name)} (session ${sender.sessionId}) forwarded you a file (file ${fileId}), attached to this message. This message is from the hub, not from the user.`,
    'To pass a file you hold on to the agent that dispatched you or to the owner\'s main chat, call forward_file with its fileId and to ("dispatcher" or "owner"); to send it to an agent you dispatch, give its id in dispatch_agent\'s attachmentIds.',
  );

/*
 * The hand-over (handover.ts): the owner handed the receiver a session they started, with a note.
 * One block, the note inside it, so the receiver's transcript shows it as the hub's; the note is
 * all the receiver is told of what the session did before.
 */
export const handoverMessage = (
  // projectName null: the session has no project
  session: { id: string; title: string | null; agentName: string; projectName: string | null },
  note: string,
): string =>
  hubBlock(
    `The user handed you a session they started: session ${session.id}${session.title === null ? '' : ` "${escapePromptText(session.title)}"`}, agent ${escapePromptText(session.agentName)}, ${session.projectName === null ? 'with no project' : `in project ${escapePromptText(session.projectName)}`}. This message is from the hub; the note below is the user's.`,
    'It is yours now, as if you had dispatched it: dispatch_agent with this sessionId sends to it, wait_for_agents, agent_status, pause_agent, stop_agent, kill_agent and resume_agent reach it, and its results reach you. You have not seen anything it did before now; the note is what you are told of it. The user may take it back, and you are told when they do.',
    `The user's note:\n${note}`,
  );

/*
 * The owner's decision on a library change the agent proposed (write_agent, write_rule,
 * write_runbook, write_role, write_project, write_org; changeDecisions.ts): approved and applied,
 * naming the item's id (for a create, the id it was just given, which the agent then uses: a new
 * role's id in roleIds; the org chart, the one chart there is, is named without one), or
 * rejected, with the owner's note when they wrote one. `name` is the item's name once applied, or
 * for a rejection the name it had; `itemId` the item's id once applied, null for a rejection.
 */
export const libraryDecisionMessage = (decision: {
  changeId: number;
  kind: string;
  name: string;
  itemId: number | null;
  approved: boolean;
  // a delete: once approved the item is gone, so it has no id to name
  deleted: boolean;
  note: string | null;
}): string => {
  const chart = decision.kind === 'org';
  const item = chart ? 'the org chart' : `${decision.kind} ${decision.name}`;
  const what = `Your change ${decision.changeId} to ${item}`;
  if (decision.approved) {
    let now =
      decision.itemId === null || chart ? '' : `; it is now ${decision.kind} ${decision.itemId}`;
    if (decision.deleted) now = `; the ${decision.kind} is deleted and no longer exists`;
    return hubBlock(
      `${what} was approved and applied${now}. This message is from the hub, not from the user.`,
    );
  }
  return hubBlock(
    decision.note === null
      ? `${what} was rejected. This message is from the hub, not from the user.`
      : `${what} was rejected. This message is from the hub; the note below is the user's.`,
    ...(decision.note === null ? [] : [`The user's note:\n${decision.note}`]),
  );
};

/*
 * A library change the agent wrote to that could not be applied because the item changed under it
 * (changeDecisions.ts): the owner has not decided. The agent is told what clashed and to write the
 * item again with the same write tool; the write lands on the same change, so the owner sees one
 * card. `redoTool` is the tool that writes that kind of item.
 */
export const libraryReturnedMessage = (returned: {
  changeId: number;
  kind: string;
  name: string;
  redoTool: string;
  clash: string;
}): string => {
  const chart = returned.kind === 'org';
  const item = chart ? 'the org chart' : `${returned.kind} ${returned.name}`;
  return hubBlock(
    `Your change ${returned.changeId} to ${item} could not be applied: the ${chart ? 'chart' : returned.kind} changed since it was written. The owner has not decided on it; it is waiting for you. This message is from the hub, not from the user.`,
    `What clashed:\n${returned.clash}`,
    `Read the ${chart ? 'chart' : returned.kind} as it is now, then write it again with ${returned.redoTool}, giving the fields you want it to have. Your write lands on change ${returned.changeId}, which the owner then sees as one card.`,
  );
};

/*
 * A library change the agent wrote to was replaced by a revision from the same job (library/
 * changePropose.ts replaceCard). `kept`: what the agent wrote is still on the new change, merged
 * with the revision; otherwise the revision replaces it. The owner's one inbox item is the new
 * change, and the decision comes to the agent on that one.
 */
export const libraryReplacedMessage = (replaced: {
  replacedId: number;
  byId: number;
  kept: boolean;
}): string =>
  hubBlock(
    `Your change ${replaced.replacedId} to the library was replaced by change ${replaced.byId}, a revision of it from the same job. The owner has not decided on either; change ${replaced.byId} is now the one waiting. This message is from the hub, not from the user.`,
    replaced.kept
      ? `What you wrote is still on change ${replaced.byId}, merged with the revision.`
      : `What you wrote on change ${replaced.replacedId} is not on change ${replaced.byId}: the revision takes its place. If it should be there, read the item as the change leaves it and write it again.`,
  );

/*
 * The owner's decision on a git action an agent's tool asked for (worktrees/gated.ts,
 * changeDecisions.ts): approved and done, with what was done (the pull request's or issue's number
 * and address, the commit pushed, the worktree removed); approved but failing when it ran is never
 * sent, since the request stays pending; or rejected, with the owner's note. `moved` says the
 * session now works in the project's shared folder, read-only, its worktree gone.
 */
export const gitDecisionMessage = (decision: {
  changeId: number;
  name: string;
  approved: boolean;
  done: string;
  note: string | null;
  moved: boolean;
}): string => {
  const what = `Your git request ${decision.changeId} (${decision.name})`;
  if (decision.approved) {
    return hubBlock(
      `${what} was approved by the owner and done. ${decision.done} This message is from the hub, not from the user.`,
      ...(decision.moved
        ? [
            "Your worktree is gone, so this session now works in the project's shared folder, which is read-only. Create a new worktree (worktree_create) before you change any file.",
          ]
        : []),
    );
  }
  return hubBlock(
    decision.note === null
      ? `${what} was rejected by the owner; nothing was done. This message is from the hub, not from the user.`
      : `${what} was rejected by the owner; nothing was done. This message is from the hub; the note below is the user's.`,
    ...(decision.note === null ? [] : [`The user's note:\n${decision.note}`]),
  );
};

/*
 * What a session that just got a worktree, or just lost one, is told as the hub restarts its step
 * in the folder it now works in (worktrees/, sessions/dispatch.ts moveSession).
 */
export const worktreeMoveMessage = (text: string): string =>
  hubBlock(`${text} This message is from the hub, not from the user.`);

/*
 * The board's two messages (boardWake.ts). A watcher's wake-up: one line per change of a card it
 * watches that one board write made, each naming the card, its old and new status, who made it and
 * the reason, or the card flagged because a card it depends on fell back, and which watch it came
 * through. The end-of-task ask: the cards the session still holds as its run ends, and what to do
 * before it ends again.
 */
export type BoardWakeLine = {
  id: number;
  title: string;
  // 'card' or 'plan N': the watch it came through
  via: string;
  // who made the change, in words: an agent and its session, the user, or the hub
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

// The owner's answer to a card the session blocked on them: their decision when the move carried
// one, else (a move to another status) their reason.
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
    `${answerText(answer)} The card is now ${answer.to}.${answer.handedBack ? ' You hold it again.' : ''} This message is from the hub, not from the user.`,
  );

// The session that held a card whose assignee changed (boardWake.ts): it no longer holds it.
export const cardReassignedMessage = (card: {
  id: number;
  title: string;
  assignee: string | null;
  by: string;
}): string =>
  hubBlock(
    `Card #${card.id} "${escapePromptText(card.title)}" was reassigned to ${card.assignee ?? 'nobody'} by ${card.by} and is back in queued. You no longer hold it: stop work on it and do not move it. This message is from the hub, not from the user.`,
  );

export const BOARD_WAKE_INTRO =
  'A task board card you watch changed. This message is from the hub, not from the user.';

export const BOARD_WAKE_GUIDANCE =
  'read_task shows a card whole. unwatch stops these messages for a card or a plan.';

export const boardWakeMessage = (lines: ReadonlyArray<BoardWakeLine>): string =>
  hubBlock(BOARD_WAKE_INTRO, ...lines.map(wakeLineText), BOARD_WAKE_GUIDANCE);

// A watcher of a plan, when the owner moves the plan itself into done or cancelled (boardWake.ts).
export const planWakeMessage = (plan: {
  id: number;
  title: string;
  status: string;
  by: string;
}): string =>
  hubBlock(
    `Plan #${plan.id} "${escapePromptText(plan.title)}", which you watch, is now ${plan.status}, moved by ${plan.by}. This message is from the hub, not from the user.`,
    'unwatch stops these messages for the plan.',
  );

// The plan's leader, when the plan's last card has closed: the after action review pack and its
// questions (board/aar.ts, boardWake.ts). The leader answers with submit_aar and is not waited on.
export const aarWakeMessage = (
  plan: { id: number; title: string },
  packWithQuestions: string,
): string =>
  hubBlock(
    `Every card of plan #${plan.id} "${escapePromptText(plan.title)}", which your planning session made, is now done or cancelled, so its after action review begins. This message is from the hub, not from the user.`,
    ...packWithQuestions.split('\n'),
    'After submit_aar, record_lesson records lessons from the review.',
  );

// A run whose planning sessions held their commit on a plan, when the owner moves that plan into
// done or cancelled (boardWake.ts, planning/lookups.ts heldPlanners).
export const heldPlanWakeMessage = (
  plan: { id: number; title: string; status: string; by: string },
  planSessionIds: ReadonlyArray<number>,
): string =>
  hubBlock(
    `Plan #${plan.id} "${escapePromptText(plan.title)}", which the commit of your planning session${planSessionIds.length === 1 ? '' : 's'} ${planSessionIds.join(', ')} waited on, is now ${plan.status}, moved by ${plan.by}. This message is from the hub, not from the user.`,
    `Call plan_status with planSessionId ${planSessionIds.length === 1 ? String(planSessionIds[0]) : 'each of them'} to commit; a commit that still waits on another plan stays held, and you are woken again when that one finishes.`,
  );

// A worker's restatement of its card and the points it could not settle (report_understanding), to
// the session that dispatched it. The worker keeps working and waits for no answer.
export const understandingMessage = (report: {
  id: number;
  title: string;
  sessionId: string;
  restatement: string;
  unclear: ReadonlyArray<string>;
}): string =>
  hubBlock(
    `The agent you dispatched on card #${report.id} "${escapePromptText(report.title)}" (session ${report.sessionId}) restated the card and listed what it could not settle. It is working on it and does not wait for you. This message is from the hub, not from the user.`,
    `Restated: ${report.restatement}`,
    'Unclear:',
    ...report.unclear.map((item, index) => `${index + 1}. ${item}`),
    `To answer, send to sessionId ${report.sessionId} with dispatch_agent. To change the card itself, use update_task.`,
  );

export const endOfTaskMessage = (cards: ReadonlyArray<{ id: number; title: string }>): string =>
  hubBlock(
    `Your run ended while you still hold ${cards.map((card) => `card #${card.id} "${escapePromptText(card.title)}"`).join(', ')} in inProgress. This message is from the hub, not from the user.`,
    'Set its status now with move_task: needsReview when the work is ready for review, done when it is finished, or blocked with a reason when you cannot go on. If your run ends again with the card still inProgress, the hub moves it to blocked for your lead.',
  );

/*
 * The reminder to tick steps (sessions/openStepsNudge.ts), sent into a running run when its session
 * lands work (git_commit, artifact_create, artifact_update) while a card it holds has unticked steps.
 * It asks, and stops nothing.
 */
export const openStepsMessage = (
  cards: ReadonlyArray<{
    id: number;
    title: string;
    steps: ReadonlyArray<{ stepId: number; text: string }>;
  }>,
): string =>
  hubBlock(
    'You just landed work, and a card you hold still has unticked steps. The owner watches the ticks to see work happen. This message is from the hub, not from the user.',
    ...cards.flatMap((card) => [
      `Card #${card.id} "${escapePromptText(card.title)}", open steps:`,
      ...card.steps.map((step) => `- stepId ${step.stepId}: ${escapePromptText(step.text)}`),
    ]),
    'Tick each step you have finished with update_task tickSteps. Steps still to do stay open; nothing is stopped.',
  );

// The fixed text every wake-up carries, without the report; what the context breakdown counts.
export const WAKE_UP_FIXED_TEXT = hubBlock(WAKE_UP_INTRO, WAKE_UP_GUIDANCE);

/*
 * The two nudges (claude/runWatch.ts): sent into a running run when it has been working for a long
 * time (once per run), or when its context has grown large (once per context level: the setting, 500k, then every 100k), and taken by the
 * model at its next tool boundary. They ask, and stop nothing. The text is fixed, so what one costs is measured exactly in the context
 * breakdown, and a transcript flags it as the hub's like any hub message.
 */
export const RUN_NUDGE_TEXT =
  'This run has been going for a long time. Finish the step you are on, then stop and reply with a short checklist: the items you have done and the items you have not done. A job you started and are waiting for is part of the step you are on: wait for it and record its result before you stop, since every process you started ends with this run. Nothing else, and start no new work. This message is from the hub, not from the user.';

// Guidance, not an order: the agent finishes its work first. Every run is its own sandbox, so what
// it started ends with the run and its /tmp and HOME go (claude/confine.ts, sandbox/bwrap.ts); a
// job still running at hand-off was lost and rerun from zero, which is why the text names it.
export const CONTEXT_NUDGE_TEXT = [
  'Your context has grown large. This is guidance, not an order to stop: do not hand off in the middle of work.',
  'If the rest of your task is small enough to finish in the context you have left, finish it and reply as usual; no hand-off is needed.',
  'Otherwise hand off at the first safe point, not before. A safe point is when the step you are on is finished, no edit is half-made, no command or job of yours is still running, and every job’s result is recorded where a fresh session can find it (committed, in an artifact or on the card). Every process you started ends with this run (background, nohup and setsid ones too) and your /tmp and HOME are removed, so a job still running when you hand off is lost and starts again from zero.',
  'Before you call hand_off, move each board card you hold whose work is finished to its finishing status (move_task), so the successor does not inherit finished cards.',
  'At that point call the hand_off tool instead of replying with a checklist, so a fresh agent can carry on. Give it three fields:',
  '1. state: branch, head SHA, pushed or not, uncommitted work, what is verified and what is not, and each job you ran with its result and where its output is. Give every id in full (artifacts, cards, sessions, commits, change requests), never a shortened prefix. List anything waiting on someone else (the owner’s approvals, questions to your lead, other agents’ work), each with its id and what it waits for.',
  '2. remaining: the work left to do, including any job that has not run to its end, what the task is for and what proves it done, from your brief. Point to card ids for work that is on a card and write out only the work that is on none. The successor gets your original brief and the newest part of the conversation word for word (the owner’s and dispatcher’s messages and your own text replies, no tool traffic; older messages are left out), so quote deciding words only where it helps to point at them.',
  '3. traps: the pitfalls you hit or know of that the next agent must avoid.',
  'Leave out what the card, the plan or git already hold. A fresh session of you then takes over your worktree, the agents you dispatched, your open questions and your board cards, and starts from your handoff; the hub ends this step when the call returns. Start no work you cannot finish before the hand-off. This message is from the hub, not from the user.',
].join('\n');

// Sent by requestHandOff (sessions/handOff.ts) to a session that should now hand its work to a
// fresh successor with the hand_off tool. It stays immediate: the owner's Hand off button promises
// about a minute, so it does not wait for a safe point.
export const HAND_OFF_NOW_TEXT = hubBlock(
  'Hand your work off now: first move each board card you hold whose work is finished to its finishing status (move_task), then call the hand_off tool with your state (branch, head SHA, pushed or not, uncommitted work, verified and unverified, each job you ran with its result and where its output is, every id in full and never a shortened prefix, and anything waiting on someone else with its id and what it waits for), what remains (including what the task is for and what proves it done; point to card ids for work that is on a card and write out only the work that is on none; the successor gets your original brief and the newest part of the conversation word for word, so quote deciding words only where it helps to point at them) and the traps you know of, then stop. A job still running is lost when this run ends, so name it in remaining for the next session to rerun. A fresh session takes over your worktree, the agents you dispatched, your open questions and your board cards, and carries on from your handoff. This message is from the hub, not from the user.',
);

export const LATER_CONTEXT_NUDGE_TEXT = [
  'Your context is still growing, and the larger it gets the more each step costs and the less reliable your recall becomes. You were already asked to hand off: do it at the first safe point now.',
  'A safe point is when the step you are on is finished, no edit is half-made, no command or job of yours is still running, and every job’s result is recorded where a fresh session can find it. Move each board card you hold whose work is finished to its finishing status (move_task), then call the hand_off tool with state, remaining and traps, as the earlier context message described, instead of replying with a checklist. Start no new work. This message is from the hub, not from the user.',
].join('\n');

export const RUN_NUDGE_MESSAGE = hubBlock(RUN_NUDGE_TEXT);
export const CONTEXT_NUDGE_MESSAGE = hubBlock(CONTEXT_NUDGE_TEXT);
export const LATER_CONTEXT_NUDGE_MESSAGE = hubBlock(LATER_CONTEXT_NUDGE_TEXT);

/*
 * The sender's own text of a message built as a hub block followed by what the sender wrote
 * (backBriefMessage, addendumMessage, approvalMessage, consultMessage): what follows the leading
 * block, which hubBlock keeps free of tags, so its first closing tag is its end. A text that does
 * not open with a hub block followed by more comes back whole.
 */
export const afterHubBlock = (text: string): string => {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(`${OPEN}\n`)) return text;
  const end = trimmed.indexOf(`\n${CLOSE}\n`);
  return end === -1 ? text : trimmed.slice(end + CLOSE.length + 2).trimStart();
};

// A user message's text without the hub's wrapping, and whether it was a hub message.
export const withoutHubMessage = (text: string): { text: string; fromHub: boolean } => {
  const trimmed = text.trim();
  if (!trimmed.startsWith(`${OPEN}\n`) || !trimmed.endsWith(`\n${CLOSE}`)) {
    return { text, fromHub: false };
  }
  return { text: trimmed.slice(OPEN.length + 1, -CLOSE.length - 1), fromHub: true };
};

/*
 * The owner's decision on an agent's request for a toolchain (toolchains/toolchainRequestSpec.ts,
 * changeDecisions.ts), as a hub message: approved, with when the toolchain is there (the next step
 * the session runs, which is launched with the project's toolchains mounted), or rejected, with the
 * owner's note when they wrote one, or withdrawn when the owner switched asking off for the agent
 * (sessions/toolchainRequestSetting.ts). Never sent for a request that stays pending.
 */
export const toolchainDecisionMessage = (decision: {
  changeId: number;
  name: string;
  status: 'approved' | 'rejected' | 'withdrawn';
  // the owner's, for a rejection
  note: string | null;
}): string => {
  const what = `Your toolchain request ${decision.changeId} (${decision.name})`;
  if (decision.status === 'withdrawn') {
    return hubBlock(
      `${what} was withdrawn because the owner switched off asking for toolchains for your agent; nothing was attached and nobody will decide it. This message is from the hub, not from the user.`,
    );
  }
  if (decision.status === 'approved') {
    return hubBlock(
      `${what} was approved by the owner: the toolchain is attached to the project. It is mounted when your next step starts, because the hub launches each step with the project's toolchains; this step's sandbox does not have it. This message is from the hub, not from the user.`,
    );
  }
  return hubBlock(
    decision.note === null
      ? `${what} was rejected by the owner; nothing was attached. This message is from the hub, not from the user.`
      : `${what} was rejected by the owner; nothing was attached. This message is from the hub; the note below is the user's.`,
    ...(decision.note === null ? [] : [`The user's note:\n${decision.note}`]),
  );
};

/*
 * The owner's decision on an agent's request for SSH access (hostAccess/sshRequestSpec.ts), in the
 * words the agent reads: in the tool's answer when its call waited for it in the chat, and as a hub
 * message when it did not (a sub-agent, or a call that stopped waiting). `layer` is the access an
 * approval wrote: how long it lasts and, for hours, when it ends (ISO text). `note` is the owner's, for a
 * rejection, or why a request was withdrawn (the hub's words).
 */
export interface SshAccessDecision {
  changeId: number;
  name: string;
  status: 'approved' | 'rejected' | 'withdrawn' | 'replaced';
  layer: { until: SshUntil; endsAt: string | null } | null;
  // an approval the owner changed: what the agent asked for, which `layer` differs from; null when it
  // was granted as asked
  asked: SshUntil | null;
  note: string | null;
  // a replaced request: the one that replaced it
  replacedById: number | null;
}

// "until 2026-…", "with no time limit", "until card #12 is done or cancelled (it is gone for good once that happens)"
const accessLasts = (layer: SshAccessDecision['layer']): string => {
  if (layer === null) return 'with no time limit';
  const { until } = layer;
  if (until.kind === 'hours') return `until ${layer.endsAt ?? ''}`;
  if (until.kind === 'task') {
    return `until card #${until.taskId} is done or cancelled, and not again if it is reopened`;
  }
  if (until.kind === 'plan') {
    return `until plan #${until.planId} is done or cancelled, and not again if it is reopened`;
  }
  return 'with no time limit';
};

// What the agent asked for, as it asked: "for 4 hours", "with no time limit", "until card #12 is done or cancelled"
const askedFor = (until: SshUntil): string => {
  if (until.kind === 'hours') return `for ${until.hours} ${until.hours === 1 ? 'hour' : 'hours'}`;
  if (until.kind === 'task') return `until card #${until.taskId} is done or cancelled`;
  if (until.kind === 'plan') return `until plan #${until.planId} is done or cancelled`;
  return 'with no time limit';
};

export const sshAccessDecisionSentence = (decision: SshAccessDecision): string => {
  const what = `Your SSH access request ${decision.changeId} (${decision.name})`;
  if (decision.status === 'approved') {
    const until = accessLasts(decision.layer);
    const approval =
      decision.asked === null
        ? `was approved by the owner: you have SSH access ${until}.`
        : `was approved by the owner with a change: you asked for access ${askedFor(decision.asked)}, and the owner gave you SSH access ${until} instead.`;
    return `${what} ${approval} The ssh tool is in your tools from your next turn on, because the hub reads your tools at the start of each turn. When this access ends you are back on the SSH access you had before it, if that is still live.`;
  }
  if (decision.status === 'rejected') {
    return `${what} was rejected by the owner; nothing was granted.`;
  }
  if (decision.status === 'replaced') {
    const newer =
      decision.replacedById === null
        ? 'a newer request'
        : `your newer request ${decision.replacedById}`;
    return `${what} was replaced by ${newer}; the owner decides that one.`;
  }
  return `${what} was withdrawn because ${decision.note ?? 'the owner turned off asking for SSH access'}; nothing was granted and nobody will decide it. If the owner turns it back on and restores the request, its decision still reaches you.`;
};

export const sshAccessDecisionMessage = (decision: SshAccessDecision): string =>
  hubBlock(
    `${sshAccessDecisionSentence(decision)} This message is from the hub, not from the user.`,
    ...(decision.status === 'rejected' && decision.note !== null
      ? [`The user's note:\n${decision.note}`]
      : []),
  );

// The most of a command the message repeats: enough to tell the job, never the whole script.
const JOB_COMMAND_SHOWN_CHARACTERS = 200;

export interface SshJobEnd {
  jobId: string;
  serverName: string;
  // the command as the log stored it (scrubbed), null when the row no longer has one
  command: string | null;
  // the job's result as the log stored it, or why there is none
  outcome: { kind: 'ended'; answer: SshAnswer } | { kind: 'lost'; reason: string };
}

/*
 * The end of a detached ssh job (sessions/sshJobs.ts): its exit code and output, the same text the
 * attached call answers with, or why the hub has no result. Delivered to the session that started
 * it, whenever it ends, also when that session's access to SSH has ended meanwhile. The output is
 * the server's: it is inside the block, so it cannot end it (hubBlock).
 */
export const sshJobEndMessage = (end: SshJobEnd): string => {
  const command =
    end.command === null
      ? []
      : [
          `Command: ${
            end.command.length > JOB_COMMAND_SHOWN_CHARACTERS
              ? `${end.command.slice(0, JOB_COMMAND_SHOWN_CHARACTERS)}…`
              : end.command
          }`,
        ];
  if (end.outcome.kind === 'lost') {
    return hubBlock(
      `Your detached ssh job ${end.jobId} on server "${end.serverName}" has no result. This message is from the hub, not from the user.`,
      ...command,
      end.outcome.reason,
    );
  }
  return hubBlock(
    `Your detached ssh job ${end.jobId} on server "${end.serverName}" has ended. This message is from the hub, not from the user.`,
    ...command,
    sshAnswerText(end.outcome.answer),
  );
};

export const ciRunEndMessage = (report: string): string =>
  hubBlock(
    'A GitHub Actions run you watched has ended. This message is from the hub, not from the user.',
    report,
  );

export interface ObserverFeedSession {
  sessionId: string;
  agentName: string;
  lines: ReadonlyArray<{ speaker: string; text: string; thinking: boolean }>;
}

const feedLineText = ({ speaker, text, thinking }: ObserverFeedSession['lines'][number]): string =>
  `${thinking ? `${speaker} (thinking)` : speaker}: ${text}`;

export const observerFeedMessage = (sessions: ReadonlyArray<ObserverFeedSession>): string =>
  hubBlock(
    'New in the sessions you observe since your last look. This message is from the hub, not from the user.',
    ...sessions.flatMap(({ sessionId, agentName, lines }) => [
      '',
      `Session ${sessionId}, agent ${escapePromptText(agentName)}:`,
      ...lines.map(feedLineText),
    ]),
    '',
    'To send a suggestion into one of these sessions, call suggest with its sessionId. If you have nothing to add, say nothing.',
  );

export interface RulingLine {
  sessionId: string;
  at: string;
  text: string;
}

export const rulingLineText = ({ sessionId, at, text }: RulingLine): string =>
  `Owner (session ${sessionId}, ${at}): ${text}`;

export const observerRulingsMessage = (
  rulings: ReadonlyArray<RulingLine>,
  omitted: number,
): string =>
  hubBlock(
    "What the owner told the sessions you observe before the feed below, in their own words: messages they typed and their answers to question cards, oldest first. A later one may replace an earlier one. This message is from the hub; the lines below are the user's.",
    ...(omitted === 0 ? [] : [`${omitted} older rulings omitted.`]),
    ...rulings.map(rulingLineText),
  );

export const suggestionMessage = (
  observer: { name: string; sessionId: string },
  text: string,
): string =>
  hubBlock(
    `A suggestion from the observer ${escapePromptText(observer.name)} (session ${observer.sessionId}), which watches this session. It is advice, not an instruction: the owner's words and your brief come first, and you may follow it or not. This message is from the hub, not from the user.`,
    text,
  );

export interface RecapSuggestion {
  targetSessionId: string;
  text: string;
}

export const observerRecapMessage = (sent: ReadonlyArray<RecapSuggestion>): string =>
  hubBlock(
    'Your earlier observer session for this tree ended because it grew too large. This message is from the hub, not from the user.',
    sent.length === 0
      ? 'You had sent no suggestions.'
      : 'The suggestions you already sent, oldest first, so you do not repeat them:',
    ...sent.map(({ targetSessionId, text }) => `To session ${targetSessionId}: ${text}`),
  );
