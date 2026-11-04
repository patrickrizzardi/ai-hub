import type { Decision } from '../../../shared/validation/Board';
import { endSentence, questionText, reportText } from '../claude/tools/contract';
import type { AgentReport, AskedQuestion } from '../claude/tools/contract';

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

const OPEN = '<hub-message>';
const CLOSE = '</hub-message>';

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
      `You are a read-only consultant. The agent ${asker.name} (session ${asker.sessionId}) asks you the question below. This message is from the hub, not from the user.`,
      asker.hasProject
        ? 'You can read the project with Read, Grep and Glob. Nothing else runs: you cannot change files, run commands or start other agents. Answer the question, then stop.'
        : 'You have no project files: you work in an empty folder, so the question below holds everything you are given. Nothing runs but Read, Grep and Glob, and you cannot change files, run commands or start other agents. Answer from what the question says and what you know. If something you need is missing, say exactly what in your answer: the agent can ask you again in this same session with more. Then stop.',
    ),
    question,
  ].join('\n\n');

/*
 * A question an agent the receiver dispatched asked it (ask_agent, hubOps.ts), sent when the
 * receiver was not in a wait that could return it: the same text wait_for_agents gives.
 */
export const questionMessage = (question: AskedQuestion): string =>
  hubBlock(
    'An agent you dispatched asks you a question. This message is from the hub, not from the user.',
    questionText(question),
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
    `The user handed you a session they started: session ${session.id}${session.title === null ? '' : ` "${session.title}"`}, agent ${session.agentName}, ${session.projectName === null ? 'with no project' : `in project ${session.projectName}`}. This message is from the hub; the note below is the user's.`,
    'It is yours now, as if you had dispatched it: dispatch_agent with this sessionId sends to it, wait_for_agents, agent_status, stop_agent, pause_agent and resume_agent reach it, and its results reach you. You have not seen anything it did before now; the note is what you are told of it. The user may take it back, and you are told when they do.',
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
 * The owner's decision on a git action an agent's tool asked for (worktrees/gated.ts,
 * changeDecisions.ts): approved and done, with what was done (the pull request's or issue's number
 * and address, the commit pushed, the worktree removed); approved but failing when it ran is never
 * sent, since the request stays pending; or rejected, with the owner's note. `moved` says the
 * session now works in the project's own folder, its worktree gone.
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
    return [
      OPEN,
      `${what} was approved by the owner and done. ${decision.done} This message is from the hub, not from the user.`,
      ...(decision.moved
        ? [
            "Your worktree is gone, so this session now works in the project's own folder. Create a new worktree (worktree_create) before you change anything else.",
          ]
        : []),
      CLOSE,
    ].join('\n');
  }
  return [
    OPEN,
    decision.note === null
      ? `${what} was rejected by the owner; nothing was done. This message is from the hub, not from the user.`
      : `${what} was rejected by the owner; nothing was done. This message is from the hub; the note below is the user's.`,
    ...(decision.note === null ? [] : [`The user's note:\n${decision.note}`]),
    CLOSE,
  ].join('\n');
};

/*
 * What a session that just got a worktree, or just lost one, is told as the hub restarts its step
 * in the folder it now works in (worktrees/, sessions/dispatch.ts moveSession).
 */
export const worktreeMoveMessage = (text: string): string =>
  [OPEN, `${text} This message is from the hub, not from the user.`, CLOSE].join('\n');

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
  // a card filed for the watcher's answer by a planning session (planning/lookups.ts
  // confirmationOf): the session and what it waits on
  confirm?: { planSessionId: number; waitsOn: string };
  // a card whose worker's accept waits on the watcher's answer to its backbrief
  // (board/backbrief.ts)
  brief?: true;
} & (
  | { kind: 'moved'; from: string; to: string; reason: string | null }
  | { kind: 'flagged'; dependencyId: number; dependencyStatus: string }
);

const wakeLineText = (line: BoardWakeLine): string => {
  const card = `Card #${line.id} "${line.title}"`;
  const through = line.via === 'card' ? 'you watch the card' : `you watch ${line.via}`;
  return line.kind === 'moved'
    ? `${card} moved from ${line.from} to ${line.to}, by ${line.by}. Reason: ${line.reason === null ? 'none given.' : endSentence(line.reason)} (${through})`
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
  if (answer.decision === 'approved') return `Patrick approved #${answer.id} ${answer.title}.`;
  if (answer.decision === 'rejected') {
    return `Patrick rejected #${answer.id} ${answer.title}: ${endSentence(answer.note ?? '')}`;
  }
  return `The user answered card #${answer.id} "${answer.title}", which you blocked on them. Their answer: ${answer.reason === null ? 'none given.' : endSentence(answer.reason)}`;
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

// A hub message to one session about a card's move (board/write.ts Notice: an acceptance check
// run's failure, to the session that finished the card).
export const boardNoticeMessage = (text: string): string =>
  hubBlock(`${text} This message is from the hub, not from the user.`);

export const BOARD_WAKE_INTRO =
  'A task board card you watch changed. This message is from the hub, not from the user.';

export const BOARD_WAKE_GUIDANCE =
  'read_task shows a card whole. unwatch stops these messages for a card or a plan.';

// How a lead answers a planning session's confirmation card, in the opening message of a session
// the hub starts for the lead and in the wake of one it resumes.
const CONFIRM_HOW =
  'read_task shows the card whole, its blocked reason holding what the hub stored. Move the card to inProgress to confirm. Move it anywhere else, with a reason, to reject.';

// How a lead answers a worker's backbrief, in the opening message of a session the hub starts for
// the lead and in the wake of one it resumes or finds running.
const BACKBRIEF_HOW =
  "read_task shows the card whole, its blocked reason holding the backbrief as the hub stored it, in the worker's own words. To approve, move the card to inProgress, with a reason holding your answers to the ambiguities it lists: the card becomes the worker's and the worker is woken with your reason. To drop the work, move it to cancelled. To reject, move it anywhere else with a reason: the card goes back to queued, whatever status you named, and the worker is woken with your reason to brief again.";

const confirmLineText = (line: BoardWakeLine): Array<string> => {
  if (line.kind !== 'moved') return [];
  if (line.confirm !== undefined) {
    return [
      `Card #${line.id} is blocked on you: a planning session (${line.confirm.planSessionId}) of an agent you lead waits for your answer on its ${line.confirm.waitsOn}. ${CONFIRM_HOW}`,
    ];
  }
  return line.brief === true
    ? [
        `Card #${line.id} is blocked on you: the agent it is assigned to, which you lead, accepted it with a backbrief and waits for your answer before it starts. ${BACKBRIEF_HOW}`,
      ]
    : [];
};

export const boardWakeMessage = (lines: ReadonlyArray<BoardWakeLine>): string =>
  hubBlock(
    BOARD_WAKE_INTRO,
    ...lines.map(wakeLineText),
    ...lines.flatMap(confirmLineText),
    BOARD_WAKE_GUIDANCE,
  );

// A watcher of a plan, when the owner moves the plan itself into done or cancelled (boardWake.ts).
export const planWakeMessage = (plan: { id: number; title: string; status: string }): string =>
  hubBlock(
    `Plan #${plan.id} "${plan.title}", which you watch, is now ${plan.status}, moved by the user. This message is from the hub, not from the user.`,
    'unwatch stops these messages for the plan.',
  );

// A run whose planning sessions held their commit on a plan, when the owner moves that plan into
// done or cancelled (boardWake.ts, planning/lookups.ts heldPlanners).
export const heldPlanWakeMessage = (
  plan: { id: number; title: string; status: string },
  planSessionIds: ReadonlyArray<number>,
): string =>
  hubBlock(
    `Plan #${plan.id} "${plan.title}", which the commit of your planning session${planSessionIds.length === 1 ? '' : 's'} ${planSessionIds.join(', ')} waited on, is now ${plan.status}, moved by the user. This message is from the hub, not from the user.`,
    `Call plan_status with planSessionId ${planSessionIds.length === 1 ? String(planSessionIds[0]) : 'each of them'} to commit; a commit that still waits on another plan stays held, and you are woken again when that one finishes.`,
  );

// A card title the planner wrote, made safe to quote inside a hub message: hub-message tags removed
// (inert), whitespace collapsed to single spaces and double quotes turned to single so the quote
// holds.
const quotedTitle = (title: string): string =>
  inert(title).replaceAll(/\s+/g, ' ').replaceAll('"', "'").trim();

// The opening message of a session the hub starts for a lead because a card waits on it and the
// lead had no session to wake (planning/rapid.ts wakeLeads).
export const leadStartMessage = (card: {
  id: number;
  title: string;
  waitsOn: string;
  planSessionId: number;
}): string =>
  hubBlock(
    `Card #${card.id} is blocked on you; its title, written by the planner and not by the hub, reads: "${quotedTitle(card.title)}". A planning session (${card.planSessionId}) of an agent you lead waits for your answer on its ${card.waitsOn}. This message is from the hub, not from the user.`,
    `${CONFIRM_HOW} The card is watched for you, so its later moves wake you.`,
  );

// The opening message of a session the hub starts for a lead because a worker's accept waits on its
// answer to a backbrief and the lead had no session to wake (board/backbrief.ts).
export const backbriefLeadStartMessage = (card: { id: number; title: string }): string =>
  hubBlock(
    `Card #${card.id} is blocked on you; its title, written by an agent and not by the hub, reads: "${quotedTitle(card.title)}". The agent it is assigned to, which you lead, accepted it with a backbrief and waits for your answer before it starts. This message is from the hub, not from the user.`,
    `${BACKBRIEF_HOW} The card is watched for you, so its later moves wake you.`,
  );

export const endOfTaskMessage = (cards: ReadonlyArray<{ id: number; title: string }>): string =>
  hubBlock(
    `Your run ended while you still hold ${cards.map((card) => `card #${card.id} "${card.title}"`).join(', ')} in inProgress. This message is from the hub, not from the user.`,
    'Set its status now with move_task: needsReview when the work is ready for review, done when it is finished, or blocked with a reason when you cannot go on. If your run ends again with the card still inProgress, the hub moves it to blocked for your lead.',
  );

// The fixed text every wake-up carries, without the report; what the context breakdown counts.
export const WAKE_UP_FIXED_TEXT = hubBlock(WAKE_UP_INTRO, WAKE_UP_GUIDANCE);

/*
 * The two nudges (claude/runWatch.ts): sent into a running run when it has been working for a long
 * time (once per run), or when its context has grown large (once per session), and taken by the
 * model at its next tool boundary. They ask, and stop nothing. The text is fixed, so what one costs is measured exactly in the context
 * breakdown, and a transcript flags it as the hub's like any hub message.
 */
export const RUN_NUDGE_TEXT =
  'This run has been going for a long time. Finish the step you are on, then stop and reply with a short checklist: the items you have done and the items you have not done. Nothing else, and start no new work. This message is from the hub, not from the user.';

export const CONTEXT_NUDGE_TEXT =
  'Your context has grown large. Finish the step you are on, then stop and reply with a short checklist: the items you have done and the items you have not done, so a fresh agent can carry on from it. Nothing else, and start no new work. This message is from the hub, not from the user.';

export const RUN_NUDGE_MESSAGE = hubBlock(RUN_NUDGE_TEXT);
export const CONTEXT_NUDGE_MESSAGE = hubBlock(CONTEXT_NUDGE_TEXT);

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
