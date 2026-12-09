import type { ToolBlock } from './toolBlocks';

const SIGHT = `You can see the cards assigned to you or to agents you lead, the cards yours wait on, the cards you created, the cards in a status you hold a grant on, and the one card you were dispatched for or launched to verify. With board scope all, or as a board admin (an agent the owner made so), you see every card.`;
const CARD_WRITES = `A board admin edits any card and assigns it to any agent. Anyone else assigns only an agent they lead (view_org shows them). dependsOn takes cards you can see, as read_board lists them.`;
const ADMIN_MOVES = `A board admin has no more power to move or accept a card than any other agent.`;
const NOT_FOUND = `A card you cannot see answers "Card not found", the same as a missing one.`;
const HELD_PLAN = `A plan that awaits the owner's approval, or that the owner rejected, holds its cards and those of the plans below it: none moves into inProgress, needsReview, inReview or done, a card put onto it is held with it, and only the owner moves a card off it. A rejected plan's cards are cancelled. read_board shows each plan's approval and its approval card.`;
const STEPS = `A step is a piece of work to do; decisions, logs and findings go in the card notes. An agent moving a card from inProgress to needsReview or done is refused while a step is unticked: tick it (update_task tickSteps) or skip it with a reason (move_task skippedSteps). A card with no steps is refused unless move_task noSteps says why it needs none.`;
const GATE = `A move into inProgress is refused while a card it waits on is below the dependency gate.`;
const VERIFIERS = `An agent's finishing move of a card that has verifier lenses, when the org or its plan allows verifiers with them, lands in needsReview and starts one verifier session per matching verifier, each checking the claims against their evidence. When every verifier has answered with submit_verdict, the hub moves the card to done if all passed, otherwise to blocked on its lead with every verifier's findings.`;

export const boardBlock: ToolBlock = {
  id: 'boardTools',
  version: 3,
  sections: [
    {
      tools: [
        'read_board',
        'read_task',
        'create_task',
        'update_task',
        'move_task',
        'accept_task',
        'report_understanding',
        'watch',
      ],
      text: SIGHT,
    },
    { tools: ['create_task', 'update_task'], text: CARD_WRITES },
    {
      tools: ['watch', 'unwatch'],
      text: `kind says whether id is a card number or a plan id, as read_board lists them.`,
    },
    { tools: ['move_task', 'accept_task'], text: ADMIN_MOVES },
    {
      tools: [
        'read_task',
        'update_task',
        'move_task',
        'accept_task',
        'report_understanding',
        'watch',
      ],
      text: NOT_FOUND,
    },
    {
      tools: ['create_task', 'update_task', 'move_task', 'accept_task', 'read_board'],
      text: HELD_PLAN,
    },
    { tools: ['update_task', 'move_task'], text: STEPS },
    { tools: ['accept_task', 'move_task'], text: GATE },
    { tools: ['move_task', 'submit_verdict'], text: VERIFIERS },
  ],
};
