import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';
import type { AgentView } from '../../../../shared/validation/Agent';
import type { LineContextBlock } from '../../../../shared/validation/ContextBreakdown';
import {
  chainsOfCommand,
  consultReaches,
  delegateReaches,
  delegatorReaches,
  observedReaches,
} from '../../org/reach';
import type { ChainOfCommand, DelegateReach } from '../../org/reach';
import { wrapPart } from '../platformPrompt';
import { measureFixed } from './contextConstants';
import { PROMPT_TAGS } from '../promptTags';
import { lineBlockBody } from './lineBlockBody';
import { promptSafeOwnerName } from './ownerName';
import type { ContextPiece } from './piece';
import { escapePromptText } from '../../notes/promptText';

/*
 * The hub's text about an agent's place in the org chart: what its own lines (modules/org/) mean
 * for it, written by the hub in plain English to the agent. Each kind of text is one block of the
 * system prompt, after the rules (composeContext.ts). The blocks describe the agent's own direct
 * lines, plus the chain of command above its seat and the consult partners of that chain; never
 * the seats below its delegate targets, its siblings, or the rest of the chart. Knowing a seat
 * grants no reach to it: reach is the direct lines alone (org/reach.ts). An agent with no seat, or
 * a seat with nothing to say, gets no block.
 *
 * Blocks are built when a session starts and again with each message it is handed
 * (buildLineContext), as a title and a markdown body with no heading that repeats the title. The
 * session's system prompt keeps the blocks it started with (the CLI replays it), so a chart edit
 * reaches a running session as part of the next message's library note (libraryNote.ts), and the
 * session stores the blocks it was last given (sessions.lineContext), which its breakdown shows.
 * The tag a block is wrapped
 * in (BLOCKS) is applied when the prompt is composed (lineContextPieces), never stored, so a block
 * stored before the wrapper existed, whose text begins with a `## <title>` line, comes out the same
 * as a new one, without the heading. Each block's `tokens` is its stored text measured with the
 * token meter, once per distinct text per process (measureFixed keeps the counts by text), so a
 * start whose chart was seen before measures nothing; null when the meter failed, which the
 * breakdown shows as pending. It is the label a UI shows beside the block: the breakdown counts
 * the body as sent, with the wrapper, and does not read it.
 *
 * Adding a block, for a line type or behaviour a later part builds, is one small function and one
 * line in BLOCKS, with the tag the block's text is wrapped in (kebab-case, naming what the block is
 * for). The function takes the agent's seat and returns the block's title and markdown body, or
 * null when the seat has nothing to say; it reads whatever it needs of the chart itself, as
 * `delegateBlock` does. The key it is registered under is the block's `kind`, and the order of the
 * keys is the order the blocks are sent in. Nothing else changes: the pieces, the stored record,
 * the breakdown's items and its `lineContext` list all follow from the registry.
 */

interface SeatReads {
  owner: { name: string } | null;
  delegate: DelegateReach;
  delegator: DelegateReach;
  consult: DelegateReach;
  observed: DelegateReach;
  chain: ChainOfCommand;
}

type ReadOf = <Kind extends keyof SeatReads>(kind: Kind) => SeatReads[Kind];

type SeatReaders = {
  [Kind in keyof SeatReads]: (
    userId: number,
    agentIds: Array<number>,
  ) => Promise<Map<number, SeatReads[Kind]>>;
};

const ownerNamesOf = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, { name: string } | null>> => {
  const rows = await sequelize.query<{ agentId: number; name: string }>(
    `SELECT "s"."agentId", "u"."name" FROM "orgSeats" AS "s"
     JOIN "orgOwnerLines" AS "o" ON "o"."seatId" = "s"."id" AND "o"."userId" = "s"."userId"
     JOIN "users" AS "u" ON "u"."id" = "s"."userId"
     WHERE "s"."agentId" IN (:agentIds) AND "s"."userId" = :userId`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  const nameOf = new Map(rows.map(({ agentId, name }) => [agentId, { name }]));
  return new Map(agentIds.map((agentId) => [agentId, nameOf.get(agentId) ?? null]));
};

const SEAT_READERS: SeatReaders = {
  owner: ownerNamesOf,
  delegate: delegateReaches,
  delegator: delegatorReaches,
  consult: consultReaches,
  observed: observedReaches,
  chain: chainsOfCommand,
};

interface BlockText {
  title: string;
  text: string;
}

// Who the seat reports to, when the owner has drawn a line to it (orgOwnerLines, migration 48). The
// line changes only this text, never what the agent may do. The owner's name is the user's, made
// safe for a prompt (ownerName.ts); a name that names nobody is written as "the owner".
const ownerBlock = (read: ReadOf): BlockText | null => {
  const row = read('owner');
  if (row === null) return null;
  const name = promptSafeOwnerName(row.name);
  const title = 'Who you report to';
  const opening =
    name === null
      ? ['You report to the owner of this hub, the person who owns it.']
      : [`You report to ${name}, the person who owns this hub. Call them ${name}.`];
  const who = name ?? 'the owner';
  return {
    title,
    text: [
      ...opening,
      `When ${who} starts you directly, do the task you were given and nothing wider.`,
      'You report up; you never assign work up.',
    ].join('\n'),
  };
};

// A target as a list line: its name, its agentId and, when one was written, what it is for.
const describedLine = ({
  name,
  agentId,
  description,
}: {
  name: string;
  agentId: number;
  description: string | null;
}): string =>
  `- ${escapePromptText(name)} (agentId ${agentId})${description === null ? '' : `: ${escapePromptText(description)}`}`;

// The agents the seat may dispatch, from the same read the dispatch tool's reach check uses
// (org/reach.ts), so the text and what is allowed cannot differ.
const delegateBlock = (read: ReadOf): BlockText | null => {
  const { targets } = read('delegate');
  if (targets.length === 0) return null;
  const title = 'Agents you can dispatch';
  return {
    title,
    text: [
      'Your seat in the org chart lets you dispatch these agents, and only these:',
      '',
      ...targets.map(describedLine),
      '',
      'Start one with dispatch_agent, giving its agentId. Call list_agents to see which agents you ' +
        "can dispatch and each one's projects before you dispatch; an agent with no projects listed " +
        'can still be started with no project. Send it a follow-up with dispatch_agent ' +
        'and its sessionId. Use wait_for_agents, agent_status, pause_agent, stop_agent, kill_agent and ' +
        'resume_agent on the agents you started yourself. You can dispatch no other agent, and ' +
        'these tools reach no agent you did not start yourself.',
    ].join('\n'),
  };
};

// The seats above the seat, nearest first, so it knows who a question travels through and to. This
// is knowledge only: ask_agent still reaches the agent that dispatched this session, one of the
// seat's direct leaders (org/reach.ts). A seat with one direct leader is told that leader is its
// dispatcher. A seat with several is told each may dispatch it and that whichever started this
// session is the one ask_agent reaches; no direct leader is ever written as out of reach.
const chainBlock = (read: ReadOf): BlockText | null => {
  const { ancestors, ownerAtTop } = read('chain');
  if (ancestors.length === 0) return null;
  const title = 'Your chain of command';
  const about = ({ description }: { description: string | null }): string =>
    description === null ? '' : ` (${escapePromptText(description)})`;
  const several = ancestors.filter(({ depth }) => depth === 1).length > 1;
  // what the list says of one seat: a direct leader is never written as out of reach
  const labelOf = ({ depth }: { depth: number }): string => {
    if (depth > 1) return 'not reachable by you.';
    return several ? 'may dispatch you.' : 'your dispatcher. ask_agent reaches it, and only it.';
  };
  const listed = ancestors.map(
    (above) =>
      `- ${escapePromptText(above.name)} (agentId ${above.agentId})${about(above)}: ${labelOf(above)}`,
  );
  const consulting = ancestors.filter(({ consults }) => consults.length > 0);
  return {
    title,
    text: [
      'Above you, nearest first:',
      '',
      ...listed,
      ...(ownerAtTop ? ['- The owner of this hub is at the top of the chain.'] : []),
      ...(several
        ? [
            '',
            'Whichever of the agents marked may dispatch you started this session is your ' +
              'dispatcher; ask_agent reaches it and only it.',
          ]
        : []),
      ...(consulting.length === 0
        ? []
        : [
            '',
            ...consulting.map(
              ({ name, consults }) =>
                `${escapePromptText(name)} can consult: ${consults
                  .map((partner) => `${escapePromptText(partner.name)}${about(partner)}`)
                  .join(', ')}`,
            ),
          ]),
      '',
      several
        ? 'Your chain is how a question travels. When something looks outside your remit or past ' +
          'the authority of the agent that started this session, ask that agent with ask_agent ' +
          "and name who it should be escalated to: an agent above it, or one of those agents' " +
          'consult partners. Never try to contact anyone but the agent that started this ' +
          'session. When the agent that called you tells you to escalate to someone you cannot ' +
          'reach, put the question to the agent that started this session and name that someone.'
        : 'Your chain is how a question travels. When something looks outside your remit or past ' +
          "your dispatcher's authority, ask your dispatcher with ask_agent and name who it should " +
          "be escalated to: an agent above it, or one of those agents' consult partners. Never try " +
          'to contact anyone but your dispatcher. When the agent that called you tells you to ' +
          'escalate to someone you cannot reach, put the question to your dispatcher and name that ' +
          'someone.',
    ].join('\n'),
  };
};

// The agents the seat may consult, from the same read consult_agent's reach check uses.
const consultBlock = (read: ReadOf): BlockText | null => {
  const { targets } = read('consult');
  if (targets.length === 0) return null;
  const title = 'Agents you can consult';
  return {
    title,
    text: [
      'Your seat in the org chart lets you ask these agents questions, and only these:',
      '',
      ...targets.map(describedLine),
      '',
      'Ask one with consult_agent, giving its agentId and your question. It answers as a read-only ' +
        'consultant in your project if it is attached to it, and otherwise with no project files, so put ' +
        'what it needs in your question: it can read files, but changes nothing and starts no agents. ' +
        "consult_agent returns at once with the consultant's sessionId, and the answer reaches you " +
        "like a dispatched agent's report: as a <hub-message> when it finishes. Ask a follow-up " +
        'with consult_agent and its sessionId: it remembers your earlier questions.',
    ].join('\n'),
  };
};

// The agents that may dispatch the seat, whom it may ask when one of them dispatched it.
const askBlock = (read: ReadOf): BlockText | null => {
  const { targets } = read('delegator');
  if (targets.length === 0) return null;
  const title = 'Agents you can ask';
  return {
    title,
    text: [
      'These agents may dispatch you:',
      '',
      ...targets.map(({ name, agentId: id }) => `- ${escapePromptText(name)} (agentId ${id})`),
      '',
      'When one of them dispatched you, you can ask it a question with ask_agent: only the agent ' +
        'that dispatched you, never one above it. ask_agent blocks until that agent answers, and ' +
        'returns its answer. Ask only what you cannot decide or find out yourself.',
    ].join('\n'),
  };
};

// What the seat does when an agent it dispatched asks it a question.
const answerBlock = (read: ReadOf): BlockText | null => {
  const { targets } = read('delegate');
  if (targets.length === 0) return null;
  const title = 'Questions from agents you dispatch';
  return {
    title,
    text: [
      'An agent you dispatched can ask you a question with ask_agent, and it is blocked until you ' +
        'answer. wait_for_agents returns early with the question and its questionId, and returns ' +
        'at once while a question is open. When you are not waiting, the question reaches you in ' +
        'a <hub-message>. Reply with answer_agent, giving the questionId and your answer, then ' +
        'carry on or wait again.',
    ].join('\n'),
  };
};

// The agents the seat dispatches along a line whose back brief switch is on, and how to answer one.
const approveBlock = (read: ReadOf): BlockText | null => {
  const targets = read('delegate').targets.filter((line) => line.backBrief);
  if (targets.length === 0) return null;
  const title = 'Back briefs from agents you dispatch';
  return {
    title,
    text: [
      'These agents send you a back brief before they start, because their delegate line from ' +
        'your seat asks for one:',
      '',
      ...targets.map(({ name, agentId: id }) => `- ${escapePromptText(name)} (agentId ${id})`),
      '',
      'When you dispatch one of them as a new agent, its first run restates the task and how it ' +
        'will carry it out, and does not start the work: until you approve, it can only read ' +
        'files. Its back brief reaches you like any report, from wait_for_agents or as a ' +
        '<hub-message>, marked as a back brief. Approve it with dispatch_agent, giving its ' +
        'sessionId and approve: true; any text you add goes with the approval, and the agent then ' +
        'starts the work. To change the task instead, send an addendum with dispatch_agent, its ' +
        'sessionId and your text, without approve: it briefs you again. Approve only once the back ' +
        'brief has reached you.',
    ].join('\n'),
  };
};

// The agents above the seat whose line to it asks for a back brief.
const backBriefBlock = (read: ReadOf): BlockText | null => {
  const targets = read('delegator').targets.filter((line) => line.backBrief);
  if (targets.length === 0) return null;
  const title = 'Your back brief';
  return {
    title,
    text: [
      'When one of these agents dispatches you, your first run is a back brief:',
      '',
      ...targets.map(({ name, agentId: id }) => `- ${escapePromptText(name)} (agentId ${id})`),
      '',
      'Restate the task in your own words, say how you will carry it out and what you will ' +
        'check, and list your assumptions and any questions. Do not start the work: until the ' +
        'agent that dispatched you approves, only Read, Grep and Glob run and every other tool is ' +
        'refused, ask_agent included, so put your questions in the back brief. Then stop. Your ' +
        'dispatcher either approves, and you start the work, or sends an addendum, and you brief ' +
        'again.',
    ].join('\n'),
  };
};

// The agents above the seat whose line to it asks for a closing checklist.
const debriefBlock = (read: ReadOf): BlockText | null => {
  const targets = read('delegator').targets.filter((line) => line.closingChecklist);
  if (targets.length === 0) return null;
  const title = 'Your closing reply';
  return {
    title,
    text: [
      'When one of these agents dispatched you, your closing reply goes to that agent:',
      '',
      ...targets.map(({ name, agentId: id }) => `- ${escapePromptText(name)} (agentId ${id})`),
      '',
      'When you finish the work, end your closing reply with a short checklist: the items you ' +
        'have done and the items you have not done. Put anything you found that is outside your ' +
        'task under a separate heading after the checklist, not in it.',
    ].join('\n'),
  };
};

const observeBlock = (read: ReadOf): BlockText | null => {
  const { targets } = read('observed');
  if (targets.length === 0) return null;
  const title = 'Agents you observe';
  return {
    title,
    text: [
      'Your seat in the org chart lets you observe these agents, and only these:',
      '',
      ...targets.map(describedLine),
      '',
      'In your observer session the hub sends you what was said in their sessions since your ' +
        "last look: the owner's messages, messages between agents, the agent's own answers and " +
        'its thinking; never tool calls or tool results. Each session is named by its sessionId. ' +
        'Your one tool is suggest, which sends a short suggestion into one of those sessions, by ' +
        'sessionId; it reaches the agent as a message from you and it may follow it or not. You ' +
        'cannot stop, change or dispatch anything. Say nothing when you have nothing to add: a ' +
        'look that ends without a suggestion is normal.',
    ].join('\n'),
  };
};

// Each block by its kind: the tag its text is wrapped in (wrapPart, platformPrompt.ts), the reads of
// the chart it builds from and the function that builds it. The order of the keys is the order the
// blocks are sent in.
const BLOCKS: Record<
  string,
  {
    tag: string;
    needs: ReadonlyArray<keyof SeatReads>;
    build: (read: ReadOf) => BlockText | null;
  }
> = {
  owner: { tag: PROMPT_TAGS.reportsTo, needs: ['owner'], build: ownerBlock },
  chain: { tag: PROMPT_TAGS.chainOfCommand, needs: ['chain'], build: chainBlock },
  delegate: { tag: PROMPT_TAGS.canDispatch, needs: ['delegate'], build: delegateBlock },
  approve: { tag: PROMPT_TAGS.backBriefsToApprove, needs: ['delegate'], build: approveBlock },
  consult: { tag: PROMPT_TAGS.canConsult, needs: ['consult'], build: consultBlock },
  ask: { tag: PROMPT_TAGS.canAsk, needs: ['delegator'], build: askBlock },
  backBrief: { tag: PROMPT_TAGS.yourBackBrief, needs: ['delegator'], build: backBriefBlock },
  answer: { tag: PROMPT_TAGS.questionsFromAgents, needs: ['delegate'], build: answerBlock },
  debrief: { tag: PROMPT_TAGS.closingReply, needs: ['delegator'], build: debriefBlock },
  observe: { tag: PROMPT_TAGS.canObserve, needs: ['observed'], build: observeBlock },
};

type AgentRef = Pick<AgentView, 'id' | 'userId'>;
type BlockDraft = Omit<LineContextBlock, 'tokens'>;

// The blocks each agent's seat gets now, in BLOCKS order, unmeasured, from one read of the chart
// for all the agents of this user: a fixed number of queries however many agents are asked.
export const lineContextBlocksFor = async (
  userId: number,
  agents: Array<Pick<AgentView, 'id'>>,
  only?: ReadonlyArray<string>,
): Promise<Map<number, Array<BlockDraft>>> => {
  const agentIds = agents.map(({ id }) => id);
  const wanted = Object.entries(BLOCKS).filter(([kind]) => only === undefined || only.includes(kind));
  const kinds = [...new Set(wanted.flatMap(([, { needs }]) => needs))];
  const loaded = new Map(
    await Promise.all(
      kinds.map(async (kind) => [kind, await SEAT_READERS[kind](userId, agentIds)] as const),
    ),
  );
  return new Map(
    agentIds.map((agentId) => {
      const read: ReadOf = (kind) => {
        const reads = loaded.get(kind);
        if (reads === undefined) throw new Error(`The ${kind} read was not loaded for its block`);
        const value = reads.get(agentId);
        if (value === undefined) throw new Error(`No ${kind} read for agent ${agentId}`);
        return value as SeatReads[typeof kind];
      };
      return [
        agentId,
        wanted.flatMap(([kind, { build }]) => {
          const block = build(read);
          return block === null ? [] : [{ kind, ...block }];
        }),
      ];
    }),
  );
};

// The blocks the agent's seat gets now, in BLOCKS order, unmeasured: what buildLineContext stores,
// and what view_org shows (sessions/hubOrg.ts), so the two cannot differ.
export const lineContextBlocks = async (
  agent: AgentRef,
  only?: ReadonlyArray<string>,
): Promise<Array<BlockDraft>> =>
  (await lineContextBlocksFor(agent.userId, [agent], only)).get(agent.id) ?? [];

// buildLineContext for each of these agents of one user: their blocks read together and every
// text measured in one call.
export const buildLineContexts = async (
  userId: number,
  agents: Array<Pick<AgentView, 'id'>>,
  only?: ReadonlyArray<string>,
): Promise<Map<number, Array<LineContextBlock>>> => {
  const drafts = await lineContextBlocksFor(userId, agents, only);
  const texts = [...drafts.values()].flatMap((agentDrafts) => agentDrafts.map(({ text }) => text));
  if (texts.length === 0) return new Map(agents.map(({ id }) => [id, []]));
  const measured = await measureFixed(texts, userId);
  return new Map(
    [...drafts].map(([agentId, agentDrafts]) => [
      agentId,
      agentDrafts.map((draft) => ({ ...draft, tokens: measured.of(draft.text) })),
    ]),
  );
};

export const buildLineContext = async (
  agent: AgentRef,
  only?: ReadonlyArray<string>,
): Promise<Array<LineContextBlock>> =>
  (await buildLineContexts(agent.userId, [agent], only)).get(agent.id) ?? [];

// A kind no longer registered in BLOCKS (a block removed after a session stored it) is still sent,
// under its kind written as a tag, so a resumed session is never broken by a later release.
const tagOf = (kind: string): string =>
  BLOCKS[kind]?.tag ?? kind.replaceAll(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

// The blocks as the pieces composeContext returns, each wrapped in its tag when composed, so a block
// stored before the wrapper existed and one stored after it come out the same. The body is the
// piece's `fixedText`, measured as sent, and its count is not the block's stored `tokens`: a block
// stored with its heading line was counted with it.
export const lineContextPieces = (blocks: Array<LineContextBlock>): Array<ContextPiece> =>
  blocks.map((block) => {
    const tag = tagOf(block.kind);
    const body = lineBlockBody(block);
    return {
      part: { source: 'lineContext', kind: block.kind, text: wrapPart(tag, body) },
      label: block.title,
      tokens: 0,
      entries: [],
      fixedText: body,
      joins: 0,
      tag,
    };
  });
