import { questions } from '../../../../shared/planning/sequences';
import type { ToolBlock } from './toolBlocks';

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

const WAITING_ON_A_CARD = `It is refused while the session waits on the owner's answer to a card and none has come. An answer that has already come is taken in first.`;

const ASKING_THE_OWNER = `A question for the owner goes to the chat of your own session first, when plan_answer asks it (plan_status never asks in chat), and to its card only when the chat cannot settle it. In chat the owner approves (the option named for that question), leaves it on the card, or gives their own words with Other, and the call waits for the answer up to the hub's tool wait. When they answer there, the reply carries the answer already taken in and you are not woken: carry on from it. Words they type in chat count as their own words, so a quote may copy them. The chat is tried only when a hub page of theirs is open and your session is one they talk to directly (not one another agent started or holds, nor a verifier's). Otherwise, or when they choose the card, or no answer comes within the wait, or your run ends, the question stays on its card, blocked on the owner, and the session waits as for any card. The reply says which happened. The card is filed first in every case, and an answer on it while the chat waits answers the chat too.`;

const OWNER_DECISIONS = `The owner decides a card by approving it, or by rejecting it with a note in their own words. Approved: the answer stands (a proposal or draft becomes the answer; the approach pick is your recommendation; an approved brainstorm ask asks for your opinion; the whole draft at O14, S8 or E8 commits). A note reopens the question with their words kept on the answer, to answer again against them (at a brainstorm probe or bank question the note is their answer, and a probe then reopens for your challenge alone); at the approach pick (O8) a note naming one approach as listed picks it, and on the whole draft a note starting with a question's key (such as O8:) reopens that question and everything built on it. A card moved on without an answer reopens the question that waited and is left where it was put.`;

const PLAN_LEADER = `Only the plan's leader (the agent whose planning session made the plan) or an agent that leads its leader may call it; a plan no planning session made has no leader, and only the owner changes it. A plan still being planned (its planning session open or waiting on the owner) is refused until that session commits or is abandoned. Another user's plan, or a missing one, answers "Plan <id> not found".`;

export const planningBlock: ToolBlock = {
  id: 'planningTools',
  version: 2,
  sections: [
    {
      tools: SESSION_TOOLS,
      text: `A reply about a session shows its state and, while it is open, the question to answer next, so you never need to remember where you were.`,
    },
    {
      tools: SESSION_TOOLS.filter((name) => name !== 'plan_start'),
      text: YOUR_SESSION,
    },
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit', 'plan_abandon'],
      text: `It is refused once the session is committed or abandoned: plan_start opens a new one.`,
    },
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit'],
      text: WAITING_ON_A_CARD,
    },
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit'],
      text: `questionKey names the question by the key it is shown with, such as R1.`,
    },
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit', 'plan_status'],
      text: `A session that waits on a card wakes you when the owner answers it; then call plan_status.`,
    },
    {
      tools: ['plan_answer', 'plan_defer', 'plan_revisit'],
      text: `Questions are built on others (${BUILT_ON}): a question is not asked until the ones it is built on stand.`,
    },
    {
      tools: ['plan_answer', 'plan_revisit'],
      text: `It reopens every answer built on that question, directly or through others; each keeps its old answer to read.`,
    },
    {
      tools: ['plan_answer', 'plan_status'],
      text: ASKING_THE_OWNER,
    },
    {
      tools: ['plan_answer', 'plan_status'],
      text: OWNER_DECISIONS,
    },
    {
      tools: ['edit_plan', 'archive_plan'],
      text: PLAN_LEADER,
    },
  ],
};
