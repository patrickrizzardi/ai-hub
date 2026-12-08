/*
 * The planning group's shared text (tool picker category planning: the planning session tools and
 * the plan edit tools), said once here and not in each tool's description (tools/planning.ts,
 * tools/planEdit.ts). Every section's `tools` list says which tools the sentences are true of, and
 * keys the section: it is sent only to a run that holds one of them (toolBlocks.ts). A tool keeps
 * the limits that are its own.
 */
import { questions } from '../../../../shared/planning/sequences';
import type { ToolBlock } from './toolBlocks';

// The paragraphs read "Each of <tools>: <text>" in the prompt, so each is a statement about one tool.

// Which questions are built on which, from sequences.ts dependsOn.
const BUILT_ON = questions
  .filter((question) => question.dependsOn.length > 0)
  .map((question) => `${question.key} on ${question.dependsOn.join(', ')}`)
  .join('; ');

const SESSION_TOOLS = [
  'plan_start',
  'plan_answer',
  'plan_defer',
  'plan_revisit',
  'plan_abandon',
  'plan_status',
];

const YOUR_SESSION = `A planSessionId, from plan_start or plan_status, names one of your own sessions: another agent's, or a missing one, answers "Plan session <id> not found". A session is stored and belongs to your agent: only runs of your agent can continue it, in this run or a later one.`;

const WAITING_ON_A_CARD = `It is refused while the session waits on the owner's answer to a card and none has come: you are woken when they answer; then call plan_status. An answer that has already come is taken in first.`;

const ASKING_THE_OWNER = `A question for the owner goes to the chat of your own session first, when plan_answer asks it (plan_status never asks in chat), and to its card only when the chat cannot settle it. In chat the owner approves (the option named for that question), leaves it on the card, or gives their own words with Other, and the call waits for the answer up to the hub's tool wait. When they answer there, the reply carries the answer already taken in and you are not woken: carry on from it. Words they type in chat count as their own words, so a quote may copy them. The chat is tried only when a hub page of theirs is open and your session is one they talk to directly (not one another agent started or holds, nor a verifier's). Otherwise, or when they choose the card, or no answer comes within the wait, or your run ends, the question stays on its card, blocked on the owner, and the session waits as for any card: you are woken when they answer; then call plan_status. The reply says which happened. The card is filed first in every case, and an answer on it while the chat waits answers the chat too.`;

const OWNER_DECISIONS = `The owner decides a card by approving it, or by rejecting it with a note in their own words. Approved: the answer stands (a proposal or draft becomes the answer; the approach pick is your recommendation; an approved brainstorm ask asks for your opinion; the whole draft at O14, S8 or E8 commits). A note reopens the question with their words kept on the answer, to answer again against them; at the approach pick (O8) a note naming one approach as listed picks it, and on the whole draft a note starting with a question's key (such as O8:) reopens that question and everything built on it. A card moved on without an answer reopens the question that waited and is left where it was put.`;

const PLAN_LEADER = `Only the plan's leader (the agent whose planning session made the plan) or an agent that leads its leader may call it; a plan no planning session made has no leader, and only the owner changes it. A plan still being planned (its planning session open or waiting on the owner) is refused until that session commits or is abandoned. Another user's plan, or a missing one, answers "Plan <id> not found".`;

export const planningBlock: ToolBlock = {
  id: 'planningTools',
  version: 1,
  sections: [
    // every planning session tool answers with the session
    {
      tools: SESSION_TOOLS,
      text: `A reply about a session shows its state and, while it is open, the question to answer next, so you never need to remember where you were.`,
    },
    // the tools that take a session by id
    {
      tools: SESSION_TOOLS.filter((name) => name !== 'plan_start'),
      text: YOUR_SESSION,
    },
    // the tools that change an open session
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit', 'plan_abandon'],
      text: `It is refused once the session is committed or abandoned: plan_start opens a new one.`,
    },
    // the tools that cannot run while a card is awaited (plan_abandon ends the wait instead)
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit'],
      text: WAITING_ON_A_CARD,
    },
    // the tools that go by the order of the questions
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit'],
      text: `Questions are built on others (${BUILT_ON}): a question waits, and is refused by key, until the ones it is built on stand.`,
    },
    // the tools that change an answer
    {
      tools: ['plan_answer', 'plan_revisit'],
      text: `It reopens every answer built on that question, directly or through others; each keeps its old answer to read.`,
    },
    // the tools that put or take in a question to the owner
    {
      tools: ['plan_answer', 'plan_status'],
      text: ASKING_THE_OWNER,
    },
    {
      tools: ['plan_answer', 'plan_status'],
      text: OWNER_DECISIONS,
    },
    // the plan edit tools that only a plan's leader may use
    {
      tools: ['edit_plan', 'archive_plan'],
      text: PLAN_LEADER,
    },
  ],
};
