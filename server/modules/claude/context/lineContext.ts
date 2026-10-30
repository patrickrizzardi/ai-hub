import type { AgentView } from '../../../../shared/validation/Agent';
import type { LineContextBlock } from '../../../../shared/validation/ContextBreakdown';
import { consultReach, delegateReach, delegatorReach } from '../../org/reach';
import { measureFixed } from './contextConstants';
import type { ContextPiece } from './piece';

/*
 * The hub's text about an agent's place in the org chart: what its own lines (modules/org/) mean
 * for it, written by the hub in plain English to the agent. Each kind of text is one block of the
 * system prompt, after the rules (composeContext.ts), and only the agent's own direct lines are
 * ever described, never the rest of the chart. An agent with no seat, or a seat with nothing to
 * say, gets no block.
 *
 * A block is built when a session starts (buildLineContext) and stored with the session
 * (sessions.lineContext). Every turn of the session is sent the stored blocks, and its breakdown
 * shows them, so a chart edit reaches the sessions started after it and no earlier one. Each
 * block's `tokens` is its text measured with the token meter, once per distinct text per process
 * (measureFixed keeps the counts by text), so a start whose chart was seen before measures nothing;
 * null when the meter failed, which the breakdown shows as pending.
 *
 * Adding a block, for a line type or behaviour a later part builds, is one small function and one
 * line in BLOCKS. The function takes the agent's seat and returns the block's title and text, or
 * null when the seat has nothing to say; it reads whatever it needs of the chart itself, as
 * `delegateBlock` does. The key it is registered under is the block's `kind`, and the order of the
 * keys is the order the blocks are sent in. Nothing else changes: the pieces, the stored record,
 * the breakdown's items and its `lineContext` list all follow from the registry.
 */

interface Seat {
  userId: number;
  agentId: number;
}

interface BlockText {
  title: string;
  text: string;
}

// The agents the seat may dispatch, from the same read the dispatch tool's reach check uses
// (org/reach.ts), so the text and what is allowed cannot differ.
const delegateBlock = async ({ userId, agentId }: Seat): Promise<BlockText | null> => {
  const { targets } = await delegateReach(userId, agentId);
  if (targets.length === 0) return null;
  const title = 'Agents you can dispatch';
  return {
    title,
    text: [
      `## ${title}`,
      '',
      'Your seat in the org chart lets you dispatch these agents, and only these:',
      '',
      ...targets.map(({ name, agentId: id }) => `- ${name} (agentId ${id})`),
      '',
      'Start one with dispatch_agent, giving its agentId. Send it a follow-up with dispatch_agent ' +
        'and its sessionId. Use wait_for_agents, agent_status and stop_agent on the agents you ' +
        'started yourself. You can dispatch no other agent, and these tools reach no agent you did ' +
        'not start yourself.',
    ].join('\n'),
  };
};

// The agents the seat may consult, from the same read consult_agent's reach check uses.
const consultBlock = async ({ userId, agentId }: Seat): Promise<BlockText | null> => {
  const { targets } = await consultReach(userId, agentId);
  if (targets.length === 0) return null;
  const title = 'Agents you can consult';
  return {
    title,
    text: [
      `## ${title}`,
      '',
      'Your seat in the org chart lets you ask these agents questions, and only these:',
      '',
      ...targets.map(({ name, agentId: id }) => `- ${name} (agentId ${id})`),
      '',
      'Ask one with consult_agent, giving its agentId and your question. It answers as a read-only ' +
        'consultant in your project: it can read files, but changes nothing and starts no agents. ' +
        "consult_agent returns at once with the consultant's sessionId, and the answer reaches you " +
        "like a dispatched agent's report: through wait_for_agents, or as a <hub-message> when it " +
        'finishes. Ask a follow-up with consult_agent and its sessionId: it remembers your earlier ' +
        'questions.',
    ].join('\n'),
  };
};

// The agents that may dispatch the seat, whom it may ask when one of them dispatched it.
const askBlock = async ({ userId, agentId }: Seat): Promise<BlockText | null> => {
  const { targets } = await delegatorReach(userId, agentId);
  if (targets.length === 0) return null;
  const title = 'Agents you can ask';
  return {
    title,
    text: [
      `## ${title}`,
      '',
      'These agents may dispatch you:',
      '',
      ...targets.map(({ name, agentId: id }) => `- ${name} (agentId ${id})`),
      '',
      'When one of them dispatched you, you can ask it a question with ask_agent: only the agent ' +
        'that dispatched you, never one above it. ask_agent blocks until that agent answers, and ' +
        'returns its answer. Ask only what you cannot decide or find out yourself.',
    ].join('\n'),
  };
};

// What the seat does when an agent it dispatched asks it a question.
const answerBlock = async ({ userId, agentId }: Seat): Promise<BlockText | null> => {
  const { targets } = await delegateReach(userId, agentId);
  if (targets.length === 0) return null;
  const title = 'Questions from agents you dispatch';
  return {
    title,
    text: [
      `## ${title}`,
      '',
      'An agent you dispatched can ask you a question with ask_agent, and it is blocked until you ' +
        'answer. wait_for_agents returns early with the question and its questionId, and returns ' +
        'at once while a question is open. When you are not waiting, the question reaches you in ' +
        'a <hub-message>. Reply with answer_agent, giving the questionId and your answer, then ' +
        'carry on or wait again.',
    ].join('\n'),
  };
};

const BLOCKS: Record<string, (seat: Seat) => Promise<BlockText | null>> = {
  delegate: delegateBlock,
  consult: consultBlock,
  ask: askBlock,
  answer: answerBlock,
};

// The blocks the agent's seat gets now, in BLOCKS order, each with its measured token count.
export const buildLineContext = async (
  agent: Pick<AgentView, 'id' | 'userId'>,
): Promise<Array<LineContextBlock>> => {
  const seat = { userId: agent.userId, agentId: agent.id };
  const built = await Promise.all(
    Object.entries(BLOCKS).map(async ([kind, build]) => {
      const block = await build(seat);
      return block === null ? [] : [{ kind, ...block }];
    }),
  );
  const drafts = built.flat();
  if (drafts.length === 0) return [];
  const measured = await measureFixed(drafts.map(({ text }) => text));
  return drafts.map((draft) => ({ ...draft, tokens: measured.of(draft.text) }));
};

// The blocks as the pieces composeContext returns. A block's count is its whole text, so the piece
// has no introduction or joins of its own to add.
export const lineContextPieces = (blocks: Array<LineContextBlock>): Array<ContextPiece> =>
  blocks.map((block) => ({
    part: { source: 'lineContext', kind: block.kind, text: block.text },
    label: block.title,
    tokens: block.tokens,
    entries: [],
    fixedText: '',
    joins: 0,
  }));
