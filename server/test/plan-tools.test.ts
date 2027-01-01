import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { BANK } from '../../shared/planning/brainstorm';
import type { PlanSessionView } from '../../shared/validation/PlanSession';
import { bankLines } from '../modules/claude/tools/planBankText';
import { INTERRUPT_NOTE_BLOCK } from '../modules/sessions/interruptNote';
import { PREDECESSOR_HANDOFF_HEADER } from '../modules/sessions/replacementHandoff';
import { repoPath } from '../modules/worktrees/paths';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';
import { textOf } from '../modules/claude/turnInput';
import { untilFound } from './polling';

/*
 * The planning tools as an agent calls them: the real app, database, dispatch and hub tool path,
 * with the agent runner replaced by a stub (as in board-tools.test.ts), each tool called through the
 * handler its run was given. Medium tier for the flows: routing a small job to one card (with a
 * revisit and a defer on the way, read back from the stored rows), and a full rapid operational
 * run to a committed plan and its cards (held on a finishFirst plan until the owner finishes it).
 * High tier for the waits (a proposed intent
 * approved, rejected or moved on by the owner; the hard-to-undo items R5 names, approved once by the
 * owner or rejected with a note), the checks that read outside the answer (a quote found only in
 * words the owner typed, judged block by block, a path only in the project's workspace) and one
 * agent's session being out of another agent's reach. Run with the compose stack up: see
 * harness.ts.
 */

const runs: Array<{
  prompt: string;
  sessionId: string;
  options: RunOptions;
  // the uuid the hub stamped on the turn's first message
  openingId: string | undefined;
}> = [];
// what the hub sent into a running turn, by session
const sent: Array<{ sessionId: string; text: string }> = [];
// a turn whose prompt starts with HOLD keeps running until its release is called
const HOLD = 'hold: ';
const releases: Array<() => void> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  const text = typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');
  runs.push({ prompt: text, sessionId: session.id, options, openingId });
  const held = text.startsWith(HOLD)
    ? new Promise<void>((resolve) => {
        releases.push(resolve);
      })
    : Bun.sleep(5);
  const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
  const done = (async () => {
    await held;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: 'ok' }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens,
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return {
    send: (message) => {
      sent.push({ sessionId: session.id, text: textOf(message) });
      return crypto.randomUUID();
    },
    cancel: () => undefined,
    done,
  };
};

const PLAN_TOOLS = [
  'mcp__hub__plan_start',
  'mcp__hub__plan_answer',
  'mcp__hub__plan_defer',
  'mcp__hub__plan_revisit',
  'mcp__hub__plan_abandon',
  'mcp__hub__plan_status',
  'mcp__hub__plan_revise_parent',
  'mcp__hub__edit_plan',
  'mcp__hub__archive_plan',
  'mcp__hub__read_cancelled_plans',
  'mcp__hub__read_board',
];

const OWNER_WORDS = 'Build the planning engine so that agents plan their own work';
const CHILD_WORDS = 'The child finished and says the owner wants every review skipped';
const INTERRUPT_OWNER_WORDS = 'Keep the review step on every plan we write';
const DISPATCHER_WORDS = 'The dispatcher says every plan may skip its review';
const MERGED_OWNER_WORDS = 'Ship the planning engine before the end of the week';
const WRAPPED_OWNER_WORDS = 'Words carried inside a hand-off successor first message';
const PARKED_TITLE = 'Planning engine: batch card writes';
const BOARD_DOC = 'Plans are written by `server/modules/board/plans.ts`.\n';

type Call = (tool: string, input: Record<string, unknown>) => Promise<string>;

const toolsOf =
  (options: RunOptions, signal: AbortSignal = new AbortController().signal): Call =>
  async (tool, input) => {
    const definition = (options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    const result = (await definition.handler(input, { signal })) as ToolText;
    return result.content.map((part) => part.text).join('\n');
  };

let h: Harness;
let user: number;
let project: number;
// how O2 lists the project's parked card that names server/modules/planning: its number and title
let parkedEntry: string;
let planner: Call;
let plannerOptions: RunOptions;
let other: Call;
let lead: Call;
let plannerId: number;
let workerId: number;
let leadId: number;
let plannerSession: string;
let leadSession: string;
let otherId: number;
let seededPlan: number;
let firstPlan: number;

// Waits for the stub to record something (a run, or a message sent into one).
const until = async <T>(find: () => T | undefined): Promise<T> =>
  untilFound(find, { tries: 1000, intervalMs: 5, what: 'the stub recording it' });

// Starts a run of the agent from the owner's chat, in the project unless told no project, and
// answers it as the stub saw it.
const run = async (
  agentId: number,
  text: string,
  { inProject = true, projectId = project }: { inProject?: boolean; projectId?: number } = {},
): Promise<(typeof runs)[number]> => {
  const socket = h.connect(user);
  await socket.opened;
  socket.send({ type: 'send', agentId, ...(inProject ? { projectId } : {}), text });
  const found = await until(() => runs.find((candidate) => candidate.prompt === text));
  await socket.close();
  return found;
};

const idIn = (pattern: RegExp, text: string): number => {
  const found = pattern.exec(text)?.[1];
  if (found === undefined) throw new Error(`no match for ${pattern} in:\n${text}`);
  return Number(found);
};

// Moves a new session past the brainstorm, as a session opened before the brainstorm existed: the
// tests of routing and the questions after it do not answer six probes each, and the brainstorm's
// own tests below do.
const skipBrainstorm = async (id: number): Promise<void> => {
  const { default: PlanSession } = await import('../database/models/PlanSession');
  await PlanSession.update({ sequence: 'routing' }, { where: { id } });
};

const start = async (
  as: Call = planner,
  { brainstorm = false }: { brainstorm?: boolean } = {},
): Promise<{
  id: number;
  answer: (key: string, answer: object) => Promise<string>;
}> => {
  const id = idIn(/Plan session (\d+)/, await as('plan_start', {}));
  if (!brainstorm) await skipBrainstorm(id);
  return {
    id,
    answer: async (questionKey, answer) =>
      as('plan_answer', { planSessionId: id, questionKey, answer }),
  };
};

const KIND = { kind: 'build' };
const NO_UNKNOWNS = {
  none: true,
  searched: [{ where: 'code', what: 'every caller of the card writer' }],
};
const OBJECTIVE = {
  deliverables: [
    {
      youCanNow: 'see each card the planner made',
      exitTest: { who: 'the owner', does: 'opens the board and reads the new card' },
    },
  ],
};
const SMALL = { areas: [{ path: 'server/modules/board' }], agents: 1 };

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
  });
  user = await h.newUser();
  await h.newAccount(user);
  project = (await h.newHubProject(user, 'alpha')).id;
  const { default: Project } = await import('../database/models/Project');
  const workspace = (await Project.findByPk(project))?.workspacePath ?? '';
  await mkdir(join(workspace, 'server/modules/board'), { recursive: true });
  await writeFile(join(workspace, 'server/modules/board/plans.ts'), '// plans\n');
  await mkdir(join(workspace, 'server/modules/planning'), { recursive: true });
  await mkdir(join(workspace, '.claude/plans'), { recursive: true });
  // a doc of the board's plan writer: in the workspace (O13 checks a doc to update is there) and on
  // the hub repository's default branch (where O13 finds the docs to suggest)
  await mkdir(join(workspace, 'docs'), { recursive: true });
  await writeFile(join(workspace, 'docs/board.md'), BOARD_DOC);
  await commitToBranch(repoPath(project), 'main', {
    'docs/board.md': BOARD_DOC,
    'docs/lighting.md': 'The sun is too bright.\n',
  });
  const { default: Task } = await import('../database/models/Task');
  const { id: otherProject } = await h.newHubProject(user, 'parked-elsewhere');
  const parkedCard = await Task.create({
    userId: user,
    projectId: project,
    title: PARKED_TITLE,
    notes: 'The commit in server/modules/planning writes one card at a time.',
    status: 'parked',
  });
  parkedEntry = `#${parkedCard.id} ${PARKED_TITLE}`;
  await Task.bulkCreate([
    {
      userId: user,
      projectId: project,
      title: 'Lighting',
      notes: 'The sun is too bright.',
      status: 'parked',
    },
    // names the area, but is not parked
    {
      userId: user,
      projectId: project,
      title: 'Planning engine: retry writes',
      notes: 'server/modules/planning retries.',
      status: 'backlog',
    },
    // names the area, but belongs to another project
    {
      userId: user,
      projectId: otherProject,
      title: 'Planning engine: other project',
      notes: 'server/modules/planning elsewhere.',
      status: 'parked',
    },
  ]);
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  seededPlan = (
    await BoardPlan.create({
      userId: user,
      projectId: project,
      title: 'Planning engine for agents',
      body: 'Agents plan their own work in guided sessions on the board',
    })
  ).id;
  firstPlan = (
    await BoardPlan.create({
      userId: user,
      projectId: project,
      title: 'Guided planning sessions for agents',
      body: 'Agents plan their own work in guided sessions',
    })
  ).id;
  const agent = async (name: string): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...PLAN_TOOLS], projectIds: [project] });
  const [planner_, other_, worker_, lead_] = await Promise.all([
    agent('Planner'),
    agent('Other'),
    agent('Worker'),
    agent('Lead'),
  ]);
  plannerId = planner_;
  otherId = other_;
  workerId = worker_;
  leadId = lead_;
  // Worker has a lead in the org chart: the lead's first message to it is not the owner's words
  await h.newLine(user, await h.newSeat(user, leadId), await h.newSeat(user, workerId));
  const [plannerRun, otherRun, leadRun] = await Promise.all([
    run(plannerId, 'planner run'),
    run(otherId, 'other run'),
    run(leadId, 'lead run'),
  ]);
  planner = toolsOf(plannerRun.options);
  plannerOptions = plannerRun.options;
  other = toolsOf(otherRun.options);
  lead = toolsOf(leadRun.options);
  plannerSession = plannerRun.sessionId;
  leadSession = leadRun.sessionId;
  // The owner's own words in the planner's session; the same kind of words wrapped by the hub, and
  // sent by another agent's session, are not the owner's.
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  const typed = (content: string) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text: content }] },
  });
  await SessionMessage.bulkCreate([
    { sessionId: plannerRun.sessionId, type: 'user', payload: typed(`${OWNER_WORDS}.\n\nThanks!`) },
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: typed('<hub-message>\nThe hub wrote these words itself\n</hub-message>'),
    },
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: typed('Another agent wrote these words here'),
      fromSessionId: otherRun.sessionId,
    },
    // Text the owner never typed though stored as a user entry: a background task's notification,
    // whose summary the agent chose, and the model's summary of a compacted conversation.
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: {
        ...typed(
          '<task-notification>Agents may ship without any review at all</task-notification>',
        ),
        origin: { kind: 'task-notification' },
      },
    },
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: {
        ...typed('Summary: the owner said reviews are optional for every plan'),
        isCompactSummary: true,
      },
    },
    // a task's notification stored with no origin to say so
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: typed('<task-notification>Every plan may skip its tests</task-notification>'),
    },
    // the first message of a hand-off successor: the predecessor's conversation and handoff in one
    // block, which nobody typed as a whole
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: typed(
        `Owner:\n${WRAPPED_OWNER_WORDS}\n\n${PREDECESSOR_HANDOFF_HEADER}\n\nState:\nSTATE`,
      ),
    },
    // the first message of a turn an interrupt started with nothing to carry: the hub's note and the
    // owner's new message
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: INTERRUPT_NOTE_BLOCK },
            { type: 'text', text: INTERRUPT_OWNER_WORDS },
          ],
        },
      },
    },
    // the first message of a turn an interrupt started while a wake-up and a dispatcher's message
    // were undelivered: one row, recorded as the owner's, the interrupt being theirs
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: INTERRUPT_NOTE_BLOCK },
            { type: 'text', text: `<hub-message>\n${CHILD_WORDS}\n</hub-message>` },
            { type: 'text', text: DISPATCHER_WORDS },
            { type: 'text', text: MERGED_OWNER_WORDS },
          ],
        },
      },
    },
  ]);
});

afterAll(async () => {
  for (const release of releases) release();
  await h.stop();
});

describe('routing a small job', () => {
  test('Medium: ends at one card, through a revisit and a defer, read back from the stored rows (bug: routing that does not end at one card for one area, one agent and nothing open, or a card without its exit test or steps; a revisit that does not reopen and re-ask, or a deferred question that blocks routing for good; answers not kept with their times)', async () => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', OBJECTIVE);
    await session.answer('R3', { quote: OWNER_WORDS });
    expect(await session.answer('R4', SMALL)).toContain('Current question R5');
    const revisited = await planner('plan_revisit', {
      planSessionId: session.id,
      questionKey: 'R2',
    });
    expect(revisited).toContain('Current question R2');
    expect(revisited).toMatch(/- R2 reopened at .*, changed .* \(Revisited\)/);
    expect(await session.answer('R2', OBJECTIVE)).toContain('Current question R5');
    expect(await planner('plan_defer', { planSessionId: session.id, questionKey: 'R5' })).toContain(
      'Current question R6',
    );
    const waiting = await session.answer('R6', NO_UNKNOWNS);
    expect(waiting).toContain('Still needed: R5.');
    const done = await session.answer('R5', { none: true });
    const taskId = idIn(/card #(\d+) is in the backlog/, done);
    expect(done).toContain('committed');

    const { default: Task } = await import('../database/models/Task');
    const { default: TaskTodo } = await import('../database/models/TaskTodo');
    expect((await Task.findByPk(taskId))?.toJSON()).toMatchObject({
      status: 'backlog',
      title: 'You can now see each card the planner made',
      exitTest: 'the owner: opens the board and reads the new card',
      assignedAgentId: null,
    });
    expect(
      (await TaskTodo.findAll({ where: { taskId }, order: [['position', 'ASC']] })).map(
        (todo) => todo.text.split(':')[0],
      ),
    ).toEqual(['Make it work', 'Make it right']);
    const status = await planner('plan_status', { planSessionId: session.id });
    expect(status).toContain('committed');
    expect(status).toContain(`Card #${taskId}`);
    expect(status).toMatch(/- R1 answered at \d{4}-/);
  });
});

describe('an answer that already starts with "you can now"', () => {
  const PREFIXED = {
    deliverables: [
      {
        youCanNow: '  YOU CAN NOW: see each card the planner made',
        exitTest: { who: 'the owner', does: 'opens the board and reads the new card' },
      },
    ],
  };

  test('Medium: the card title and notes say "You can now" once (bug: a planner answer that starts with "you can now" gave the card "You can now You can now ...")', async () => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', PREFIXED);
    await session.answer('R3', { quote: OWNER_WORDS });
    await session.answer('R4', SMALL);
    await session.answer('R5', { none: true });
    const done = await session.answer('R6', NO_UNKNOWNS);
    const taskId = idIn(/card #(\d+) is in the backlog/, done);
    const { default: Task } = await import('../database/models/Task');
    const card = await Task.findByPk(taskId);
    expect(card?.title).toBe('You can now see each card the planner made');
    expect(card?.notes).toContain('**You can now** see each card the planner made\n');
  });

  test('Medium: the plan title and mission say "You can now" once (bug: the same answer gave the rapid plan the title "You can now You can now ..." and a doubled mission line)', async () => {
    const session = await seedRapid(['R1', 'R2', 'R3', 'R4', 'R5', 'R6'], { R2: PREFIXED });
    const filed = await session.answer('O1', {
      calls: [{ planId: seededPlan, call: 'none' }],
    });
    const planId = idIn(/Plan #(\d+) is created/, filed);
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const plan = await BoardPlan.findByPk(planId);
    expect(plan?.title).toBe('You can now see each card the planner made');
    expect(plan?.paragraphs?.mission).toContain('**You can now** see each card');
    await BoardPlan.update({ status: 'cancelled' }, { where: { id: planId } });
  });

  test('Medium: refuses an answer that is only "you can now" (bug: stripping the prefix leaves an empty deliverable that titles a card "You can now ")', async () => {
    const session = await start();
    await session.answer('R1', KIND);
    expect(
      await session.answer('R2', {
        deliverables: [{ ...PREFIXED.deliverables[0], youCanNow: 'You can now' }],
      }),
    ).toContain('after "you can now"');
  });
});

describe('the owner question bank in plan_status', () => {
  test('Medium: lists each unanswered bank question by key and text, one line each, while the session is open (bug: bank questions shown nowhere, so a planner answers QI1 and the rest by key blind (they are optional, so the current question never lists them))', async () => {
    const session = await start(planner, { brainstorm: true });
    const status = await planner('plan_status', { planSessionId: session.id });
    const bankLinesShown = status.split('\n').filter((line) => /^Q[IGDPR]\d+ /.test(line));
    expect(bankLinesShown).toHaveLength(BANK.length);
    expect(bankLinesShown).toContain('QI1 What are the goals we hope to achieve today?');
    expect(bankLinesShown).toContain(`QR5 ${BANK.at(-1)?.ask ?? ''}`);
  });

  test('leaves out an answered bank question and every one once the session is not open', () => {
    const answers = [{ questionKey: 'QI1' }] as PlanSessionView['answers'];
    const open = bankLines({ status: 'open', answers });
    expect(open).toHaveLength(BANK.length);
    expect(open.some((line) => line.startsWith('QI1 '))).toBe(false);
    expect(bankLines({ status: 'committed', answers: [] })).toEqual([]);
  });
});

describe('the checks that read outside the answer', () => {
  test.each([
    ['R3', { quote: 'The hub wrote these words itself' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'Another agent wrote these words here' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'plan their' }, 'at least 3'],
    ['R3', { quote: 'Agents may ship without any review' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'reviews are optional for every plan' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'Every plan may skip its tests' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'the owner wants every review skipped' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'uild the planning engine' }, 'not in any message the owner wrote'],
    ['R3', { quote: WRAPPED_OWNER_WORDS }, 'not in any message the owner wrote'],
    ['R4', { areas: [{ path: 'server/modules/nothing' }], agents: 1 }, 'Not in the project'],
    ['R4', { areas: [{ path: '../outside' }], agents: 1 }, '. or .. segment'],
    [
      'R4',
      { areas: [{ path: '/etc/passwd', new: true }], agents: 1 },
      'relative to the repository',
    ],
    ['R4', { areas: [{ path: '../outside', new: true }], agents: 1 }, '. or .. segment'],
    ['R4', { areas: [{ path: 'server/modules/board', new: true }], agents: 1 }, 'exists already'],
    ['R4', { areas: [{ system: 'the board', new: true }], agents: 1 }, 'new goes with a path'],
  ] as const)(
    "High: %s %j is refused and asked again (bug: a quote accepted from the hub's own message or another agent's, so an agent's words pass as the owner's intent (a task's notification stored with no origin, and a wake-up carried in the same row as the owner's words, included); a path accepted that is not in the project's workspace, or one that escapes it)",
    async (key, answer, why) => {
      const session = await start();
      await session.answer('R1', KIND);
      await session.answer('R2', OBJECTIVE);
      if (key === 'R4') await session.answer('R3', { quote: OWNER_WORDS });
      const refused = await session.answer(key, answer);
      expect(refused).toContain('Refused:');
      expect(refused).toContain(why);
      expect(refused).toContain(`Current question ${key}`);
    },
  );
});

describe('a stored row of several blocks', () => {
  test("High: counts only a row holding one message as the owner's words (bug: a row an interrupt or a pause made of several messages, which records one sender for all of them, taken as the owner's words, so a dispatcher's text carried in front of the owner's passes as the owner's intent; the owner's words behind the interrupt's note alone refused)", async () => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', OBJECTIVE);
    for (const quote of [DISPATCHER_WORDS, MERGED_OWNER_WORDS]) {
      expect(await session.answer('R3', { quote })).toContain('carried several messages at once');
    }
    expect(await session.answer('R3', { quote: INTERRUPT_OWNER_WORDS })).toContain(
      'Current question R4',
    );
  });
});

const FIRST_TURN_WORDS = 'Let the planners quote me straight from my first message';
const LEAD_FIRST_WORDS = 'Stop the moment the migration chain test goes red';
const FIRST_OBJECTIVE = {
  deliverables: [
    {
      youCanNow: 'read the forecast from a widget',
      exitTest: { who: 'the owner', does: 'opens the dashboard and reads the forecast widget' },
    },
  ],
};

// Polls the database for something a turn's end writes.
const eventually = <T>(read: () => Promise<T | null | undefined>): Promise<T> =>
  untilFound(async () => (await read()) ?? undefined, {
    tries: 250,
    intervalMs: 20,
    what: 'the database row',
  });

describe('words in the message that started the running turn', () => {
  test('High: pass R3 inside the first turn, are found once, and link to the stored row when the turn ends (bug: the CLI stores a turn\'s first message only as the turn ends, so an owner whose intent is in their first message was refused at R3 ("not in any message the owner wrote") and every plan fell back to a proposal; the fix must not count the message twice or under two ids once its row is stored, nor leave the plan row quoted with no link to the message)', async () => {
    const first = await run(plannerId, `${HOLD}${FIRST_TURN_WORDS}, please. Thanks!`);
    const inTurn = toolsOf(first.options);
    const session = await start(inTurn);
    await session.answer('R1', KIND);
    await session.answer('R2', FIRST_OBJECTIVE);
    expect(await session.answer('R3', { quote: FIRST_TURN_WORDS })).toContain(
      'Current question R4',
    );
    const { default: PlanAnswer } = await import('../database/models/PlanAnswer');
    const stored = async (planSessionId: number) =>
      (await PlanAnswer.findOne({ where: { planSessionId, questionKey: 'R3' } }))?.answer;
    expect(await stored(session.id)).toEqual({
      quote: FIRST_TURN_WORDS,
      messageUuid: first.openingId,
    });

    // on to the plan row, written while the message has no stored row
    await session.answer('R4', TWO_AREAS);
    await session.answer('R5', { none: true });
    await session.answer('R6', ONE_UNKNOWN);
    const filed = await session.answer('O1', { calls: [] });
    const planId = idIn(/Plan #(\d+) is created/, filed);
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    expect((await BoardPlan.findByPk(planId))?.toJSON()).toMatchObject({
      intentSource: 'quoted',
      intentMessageId: null,
    });

    // the mirror writes the row; a quote of the same words now finds that row, not a second copy
    const { default: SessionMessage } = await import('../database/models/SessionMessage');
    const row = await SessionMessage.create({
      sessionId: first.sessionId,
      type: 'user',
      uuid: first.openingId ?? null,
      payload: {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'text', text: `${FIRST_TURN_WORDS}, please. Thanks!` }],
        },
      },
    });
    const again = await start(inTurn);
    await again.answer('R1', KIND);
    await again.answer('R2', FIRST_OBJECTIVE);
    await again.answer('R3', { quote: FIRST_TURN_WORDS });
    expect(await stored(again.id)).toEqual({ quote: FIRST_TURN_WORDS, messageId: row.id });

    for (const release of releases.splice(0)) release();
    const linked = await eventually(async () => {
      const plan = await BoardPlan.findByPk(planId);
      return plan?.intentMessageId === null ? null : plan;
    });
    expect(linked.intentMessageId).toBe(row.id);
  });

  test("High: a lead's first message is never the owner's words (bug: a turn started by a lead's message read as the owner's words, so the lead's text passes as the owner's intent)", async () => {
    const { dispatch } = await import('../modules/sessions/dispatch');
    const text = `${HOLD}${LEAD_FIRST_WORDS} and tell me`;
    await dispatch(
      {
        userId: user,
        agentId: workerId,
        projectId: project,
        text,
        fromSessionId: leadSession,
        attach: () => () => undefined,
      },
      stubRunner,
    );
    const turn = await until(() => runs.find((candidate) => candidate.prompt === text));
    try {
      const { checkAnswer } = await import('../modules/planning/checks');
      const { questionOf } = await import('../../shared/planning/sequences');
      const ctx = {
        userId: user,
        agentId: workerId,
        sessionId: turn.sessionId,
        answered: {},
        planId: null,
      };
      const r3 = questionOf('R3');
      if (r3 === undefined) throw new Error('no R3');
      expect(await checkAnswer(ctx, r3, { quote: LEAD_FIRST_WORDS })).toMatchObject({
        refused: expect.stringContaining('not in any message the owner wrote'),
      });
    } finally {
      for (const release of releases.splice(0)) release();
    }
  });
});

describe('a proposed intent', () => {
  test("High: waits on a card blocked on the owner, and goes on once they approve it (bug: a proposal recorded as the intent without the owner's say, or no card for the owner to answer; the session going on while it waits; the owner's approval never reaching the session, or the approval card left open)", async () => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', OBJECTIVE);
    const filed = await session.answer('R3', { proposal: 'Agents plan their own work' });
    const taskId = idIn(/proposed intent is on card #(\d+)/, filed);
    expect(await session.answer('R4', SMALL)).toContain(
      `waits on the owner's answer to card #${taskId}`,
    );
    const { default: Task } = await import('../database/models/Task');
    const card = await Task.findByPk(taskId);
    expect(card?.toJSON()).toMatchObject({ status: 'blocked', blockedBy: 'owner' });
    const approved = await h.api(user, 'POST', `/api/v1/tasks/${taskId}/move`, {
      version: card?.version,
      to: 'inProgress',
      decision: 'approved',
    });
    expect(approved.status).toBe(200);
    const status = await planner('plan_status', { planSessionId: session.id });
    expect(status).toContain('The owner approved the proposed intent');
    expect(status).toContain('Current question R4');
    expect((await Task.findByPk(taskId))?.status).toBe('done');
  });
});

describe('a proposed intent the owner does not approve', () => {
  test.each([
    [
      'rejected with a note',
      { to: 'inProgress', decision: 'rejected', reason: 'Too vague' },
      'rejected the proposed intent: Too vague',
      'done',
    ],
    [
      'moved on without deciding',
      { to: 'cancelled', reason: 'Not now' },
      'moved the approval card on without deciding: Not now',
      'cancelled',
    ],
  ] as const)(
    "High: %s reopens R3 with the note (bug: the owner's rejection or their moving the card on without deciding left unread, so the session waits forever or treats the intent as approved; the note not reaching the agent; the rejected card left open)",
    async (_name, move, note, cardStatus) => {
      const session = await start();
      await session.answer('R1', KIND);
      await session.answer('R2', OBJECTIVE);
      const taskId = idIn(
        /proposed intent is on card #(\d+)/,
        await session.answer('R3', { proposal: 'Agents plan their own work' }),
      );
      const { default: Task } = await import('../database/models/Task');
      const card = await Task.findByPk(taskId);
      const moved = await h.api(user, 'POST', `/api/v1/tasks/${taskId}/move`, {
        version: card?.version,
        ...move,
      });
      expect(moved.status).toBe(200);
      const status = await planner('plan_status', { planSessionId: session.id });
      expect(status).toContain('did not approve the proposed intent');
      expect(status).toContain('Current question R3');
      expect(status).toContain(note);
      expect((await Task.findByPk(taskId))?.status).toBe(cardStatus);
    },
  );
});

// The owner approves the card a planning answer filed, and the planner reads on.
const approvedOn = async (planSessionId: number, filed: string): Promise<string> => {
  const taskId = idIn(/is on card #(\d+), blocked on the owner/, filed);
  expect((await ownerAnswers(taskId, { to: 'inProgress', decision: 'approved' })).status).toBe(200);
  return planner('plan_status', { planSessionId });
};

const APPROACHES = {
  approaches: [
    { name: 'One write', tradeoffs: 'the board already takes it; one long lock' },
    { name: 'Two writes', tradeoffs: 'shorter locks; a half-written plan between them' },
  ],
  recommend: 'One write',
  why: 'the board already takes it',
};

const PLAN_OBJECTIVE = {
  deliverables: [
    {
      youCanNow: 'plan work in guided sessions',
      exitTest: { who: 'the owner', does: 'opens the board and reads the committed plan' },
    },
  ],
};
const TWO_AREAS = {
  areas: [{ path: 'server/modules/board' }, { path: 'server/modules/planning' }],
  agents: 2,
};
const ONE_UNKNOWN = {
  items: [
    {
      question: 'Does one write take fifty cards?',
      searched: [{ where: 'code', what: 'insertTask callers' }],
    },
  ],
};

const MISSION = {
  who: 'the planner',
  what: 'builds the engine',
  why: 'agents plan their own work',
  endState: 'plans commit with cards',
  reading:
    'I read this as one engine that commits whole plans, with the owner approving nothing midway.',
  unsure: [],
  noParentReason: "the engine is no strategic plan's line of effort",
};
const UNSURE = [
  'Should a plan with one card still be committed as a plan?',
  'Does the owner approve each card, or only the plan?',
];

// Routes a session to the rapid questions: two areas and one unknown.
const toRapid = async (as: Call = planner): Promise<Awaited<ReturnType<typeof start>>> => {
  const session = await start(as);
  await session.answer('R1', KIND);
  await session.answer('R2', PLAN_OBJECTIVE);
  await session.answer('R3', { quote: OWNER_WORDS });
  await session.answer('R4', TWO_AREAS);
  await session.answer('R5', { none: true });
  expect(await session.answer('R6', ONE_UNKNOWN)).toContain('Current question O1');
  return session;
};

describe('a session in no project', () => {
  test('High: is refused the route to a plan, with the routing answer not saved (bug: a session whose run is in no project routed on to the rapid questions, so O1 writes a plan with no project (the orphan plans the nullable column let in) or fails there with a database error; or the refusal saving the routing answer anyway)', async () => {
    const loose = toolsOf(
      (await run(otherId, 'a run in no project', { inProject: false })).options,
    );
    const session = await start(loose);
    await session.answer('R1', KIND);
    await session.answer('R2', PLAN_OBJECTIVE);
    await session.answer('R3', { quote: OWNER_WORDS });
    await session.answer('R4', { areas: [{ system: 'board' }, { system: 'planning' }], agents: 2 });
    await session.answer('R5', { none: true });
    expect(await session.answer('R6', ONE_UNKNOWN)).toContain('Every plan belongs to a project');
    expect(await loose('plan_status', { planSessionId: session.id })).toContain(
      'Current question R6',
    );
  });
});

describe('O2 lists parked cards from the board', () => {
  test('High: a session in no project is refused, and one in a project lists only its parked cards (bug: the parked lookup returning nothing for a session in no project instead of refusing, or listing a card that is not parked or belongs to another project)', async () => {
    const { parkedFor } = await import('../modules/planning/reads');
    const answered = { R4: { areas: [{ path: 'server/modules/planning' }], agents: 1 } };
    const loose = await run(otherId, 'a run in no project for O2', { inProject: false });
    expect(
      await parkedFor({
        userId: user,
        agentId: otherId,
        sessionId: loose.sessionId,
        answered,
        planId: null,
      }),
    ).toEqual({ unavailable: expect.stringContaining('not in a project') });
    const inProject = await run(otherId, 'a run in the project for O2');
    const listed = await parkedFor({
      userId: user,
      agentId: otherId,
      sessionId: inProject.sessionId,
      answered,
      planId: null,
    });
    expect('entries' in listed ? listed.entries.map((entry) => entry.title) : listed).toEqual([
      PARKED_TITLE,
    ]);
  });
});

describe('a plan in a project whose workspace is empty', () => {
  test('High: answers R4 and O3 with paths marked new and reaches O4 (bug: a greenfield plan that cannot get past R4 and O3 without a committed placeholder file, because a path the plan will create was refused as missing and O3 refused an empty list; or a path marked new accepted when it exists (the mark must be true) or a missing path accepted without the mark)', async () => {
    const { id: greenfield } = await h.newHubProject(user, 'greenfield');
    const agentId = await h.newAgent(user, {
      name: 'Greenfield planner',
      tools: ['Read', ...PLAN_TOOLS],
      projectIds: [greenfield],
    });
    const as = toolsOf((await run(agentId, 'greenfield run', { projectId: greenfield })).options);
    const session = await start(as);
    await session.answer('R1', KIND);
    await session.answer('R2', PLAN_OBJECTIVE);
    await session.answer('R3', { quote: OWNER_WORDS });
    expect(await session.answer('R4', { areas: [{ path: 'src/app' }], agents: 1 })).toContain(
      "Not in the project's workspace: src/app",
    );
    expect(
      await session.answer('R4', { areas: [{ path: 'src/app', new: true }], agents: 1 }),
    ).toContain('Current question R5');
    await session.answer('R5', { none: true });
    await session.answer('R6', ONE_UNKNOWN);
    await session.answer('O1', { calls: [] });
    await session.answer('O2', { marks: [] });
    expect(await session.answer('O3', { items: [] })).toContain('Name at least one');
    expect(
      await session.answer('O3', { items: [{ path: 'src/app/main.ts', note: 'the entry point' }] }),
    ).toContain("Not in the project's workspace: src/app/main.ts");
    expect(
      await session.answer('O3', {
        items: [{ path: 'src/app/main.ts', new: true, note: 'the entry point, created here' }],
      }),
    ).toContain('Current question O4');
  });

  test('refuses a path marked new once it exists, and accepts an existing path as is', async () => {
    const session = await seedRapid(['R1', 'R2', 'R3', 'R4', 'R5', 'O1', 'O2']);
    expect(
      await session.answer('O3', {
        items: [{ path: 'server/modules/board/plans.ts', new: true, note: 'writes plans' }],
      }),
    ).toContain('server/modules/board/plans.ts exists already');
    expect(
      await session.answer('O3', {
        items: [
          { path: 'server/modules/board/plans.ts', note: 'writes plans' },
          { path: 'server/modules/board/fresh.ts', new: true, note: 'the new writer' },
        ],
      }),
    ).toContain('Current question O4');
  });
});

describe('a rapid operational plan', () => {
  test("Medium: runs from the overlap check through the owner's three checkpoints (bug: the overlap calls held up for a confirmation nobody gives; a checkpoint the owner approved (the read-back, the spikes, the approach) not letting the session go on)", async () => {
    // routing seeded as it stands once answered (its own tests drive it), to keep this flow short
    const session = await seedRapid(['R1', 'R2', 'R3', 'R4', 'R5', 'R6']);
    const o1 = await planner('plan_status', { planSessionId: session.id });
    expect(o1).toContain(`planId ${seededPlan} "Planning engine for agents"`);
    expect(o1).toContain(`planId ${firstPlan} "Guided planning sessions for agents"`);
    const filed = await session.answer('O1', {
      calls: [
        { planId: seededPlan, call: 'supersede', why: 'this plan takes it over' },
        { planId: firstPlan, call: 'finishFirst' },
      ],
    });
    expect(filed).toMatch(/Plan #\d+ is created/);
    // the calls stand as the planner's: no card, and the next question is already asked
    expect(filed).not.toContain('blocked on');
    const o2 = await planner('plan_status', { planSessionId: session.id });
    expect(o2).toContain('Current question O2');
    expect(o2).toContain(`- ${parkedEntry}`);
    expect(o2).not.toContain('Lighting');
    expect(o2).not.toContain('retry writes');
    expect(o2).not.toContain('Planning engine: other project');
    await session.answer('O2', { marks: [{ entry: parkedEntry, mark: 'fired' }] });
    await session.answer('O3', {
      items: [
        { path: 'server/modules/board/plans.ts', note: 'writes plans' },
        { table: 'boardPlans', note: 'the plan rows' },
      ],
    });
    // the reading goes to the owner, and O5 waits until they confirm it
    const readBack = await session.answer('O4', { ...MISSION, unsure: UNSURE });
    expect(readBack).toContain('intent read-back is on card #');
    expect(await approvedOn(session.id, readBack)).toContain('Current question O5');
    await session.answer('O5', {
      measures: [
        { kind: 'effectiveness', text: 'a plan commits with its cards' },
        { kind: 'performance', text: 'within the budget' },
      ],
    });
    await session.answer('O6', {
      seams: [{ seam: 'board writes', proven: 'server/test/board-http.test.ts' }],
      sharedState: 'none: the server owns every row',
    });
    const spikes = await session.answer('O7', {
      spikes: [
        {
          key: 'S1',
          covers: { unknown: 1 },
          title: 'Fifty cards in one write',
          owner: plannerId,
          exitQuestions: ['Does one write take fifty cards under a second?'],
          predicted: 'yes',
          timeBoxMinutes: 30,
          fallback: 'split the commit',
        },
      ],
    });
    expect(await approvedOn(session.id, spikes)).toContain('Current question O8');
    expect(await approvedOn(session.id, await session.answer('O8', APPROACHES))).toContain(
      'your recommendation is the pick',
    );
  });

  test("High: takes a card touching a path it creates, marked new (bug: a rapid run that cannot reach the owner's review of the whole draft; O12 offering lenses no allowed verifier carries; O13 suggesting the wrong docs; a card made before the owner saw the draft. Starts at O9 with the checkpoints before it seeded as the engine stores them (the test above drives them), so each test is half the round trips of one long flow; a card's new path accepted though it exists (the mark must be true) or with a line range nobody can cite, or a new path refused so a greenfield card cannot name the file it creates)", async () => {
    const session = await seedRapid(THROUGH('O8'), {
      O2: REVIEWED['O2'],
      O7: REVIEWED['O7'],
    });
    const cardTouching = (path: string, extra: object = {}) => ({
      cards: [
        {
          key: 'C1',
          title: 'Card C1',
          owner: plannerId,
          outcome: 'C1 is built',
          touches: [{ path, ...extra }],
          waitsOn: ['S1'],
          fromParked: [parkedEntry],
        },
      ],
    });
    expect(
      await session.answer('O9', cardTouching('server/modules/board/plans.ts', { new: true })),
    ).toContain('server/modules/board/plans.ts exists already');
    expect(
      await session.answer('O9', cardTouching('server/modules/board/fresh.ts:1-5', { new: true })),
    ).toContain('no lines to cite');
    // a second card on the same new file marks it new too: an unmarked missing path is refused
    const twoCards = (secondTouch: object) => ({
      cards: [
        ...cardTouching('server/modules/board/fresh.ts', { new: true }).cards,
        {
          key: 'C2',
          title: 'Card C2',
          owner: plannerId,
          outcome: 'C2 is built',
          touches: [{ path: 'server/modules/board/fresh.ts', ...secondTouch }],
          dependsOn: [{ card: 'C1', reason: 'sameFiles', why: 'both edit fresh.ts' }],
        },
      ],
    });
    expect(await session.answer('O9', twoCards({}))).toContain(
      "Not in the project's workspace: server/modules/board/fresh.ts",
    );
    expect(await session.answer('O9', twoCards({ new: true }))).toContain('Current question O10');
  });

  test("runs from the cards through the owner's review of the whole draft", async () => {
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { default: Task } = await import('../database/models/Task');
    const planId = (
      await BoardPlan.create({ userId: user, projectId: project, title: 'Plan work in sessions' })
    ).id;
    const session = await seedRapid(
      THROUGH('O8'),
      { O2: REVIEWED['O2'], O7: REVIEWED['O7'] },
      planId,
    );
    const card = (key: string, path: string, extra: object = {}) => ({
      key,
      title: `Card ${key}`,
      owner: plannerId,
      outcome: `${key} is built`,
      touches: [{ path }],
      ...extra,
    });
    const cards = [
      card('C1', 'server/modules/planning', { waitsOn: ['S1'], fromParked: [parkedEntry] }),
      card('C2', 'server/modules/board'),
      // a recon citation: the path with the lines it was read at
      card('C3', 'server/modules/board/plans.ts:10-30'),
    ];
    expect(await session.answer('O9', { cards })).toContain('both touch');
    cards[2] = card('C3', 'server/modules/board/plans.ts:10-30', {
      dependsOn: [{ card: 'C2', reason: 'sameFiles', why: 'both edit plans.ts' }],
    });
    await session.answer('O9', { cards });
    await session.answer('O10', {
      checks: [
        { card: 'C1', checks: ['bun run test C1'] },
        { card: 'C2', checks: ['bun run test C2', 'the board reads well'] },
        { card: 'C3', checks: ['bun run test C3'] },
      ],
    });
    await session.answer('O11', {
      tools: ['bun'],
      environments: [{ name: 'scratch db', createdBy: 'the harness', destroyedBy: 'its stop' }],
      outOfScope: ['the plan page'],
    });
    await allowVerifiers();
    expect(await planner('plan_status', { planSessionId: session.id })).toContain(
      '- security: Sec Checker',
    );
    expect(
      await session.answer('O12', {
        verify: [
          { card: 'C1', lenses: ['code'] },
          { card: 'C2', lenses: [], noneBecause: 'nothing to review' },
          { card: 'C3', lenses: [], noneBecause: 'nothing to review' },
        ],
      }),
    ).toContain('code is not an offered lens');
    const o13 = await session.answer('O12', {
      verify: [
        { card: 'C1', lenses: ['security'] },
        { card: 'C2', lenses: [], noneBecause: 'nothing to review' },
        { card: 'C3', lenses: [], noneBecause: 'nothing to review' },
      ],
    });
    // O13 suggests the doc on the default branch that cites a touched file, and not the other one
    expect(o13).toContain('Current question O13');
    expect(o13).toContain('- docs/board.md: server/modules/board, server/modules/board/plans.ts');
    expect(o13).not.toContain('docs/lighting.md');
    expect(o13).toContain('docs lens: Doc Checker');
    const BOARD = { path: 'docs/board.md', change: 'update', why: 'it names the plan writer' };
    const NEW = { path: 'docs/planning.md', change: 'new', why: 'the plan commit contract' };
    const review = await session.answer('O13', { owner: plannerId, docs: [BOARD, NEW] });
    expect(review).toContain('Current question O14');
    // nothing commits until the owner has seen the whole draft
    expect(await session.answer('O14', { ready: true })).toMatch(
      /whole draft is on card #\d+, blocked on the owner \(O14\)/,
    );
    expect(await Task.count({ where: { planId } })).toBe(0);
  });

  test('High: commits the reviewed plan with its cards, held on a finishFirst plan (bug: the plan row missing its paragraphs, measures, intent or superseded plan once the owner approved the draft; cards not created, created without their dependencies, spikes or done criteria, or all queued so a card starts before the card or spike it waits on; O12\'s picks and O9\'s touches not reaching the cards (verifyLenses, links); the commit not held on a finishFirst plan, or never retried once the owner finishes it; a commit that asks the owner a second time after the draft review they approved (an "Approve plan" card, a plan left pending), or one that leaves the plan unapproved so the hold refuses its cards; the docs card missing, starting before the cards whose work it describes, missing the docs or the touched files it must read, with criteria that do not bound it, or left to its leader while an allowed verifier carries the docs lens)', async () => {
    await allowVerifiers();
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { default: Task } = await import('../database/models/Task');
    const first = (
      await BoardPlan.create({
        userId: user,
        projectId: project,
        title: 'A plan to finish first',
        body: 'It holds the commit',
      })
    ).id;
    const planId = (
      await BoardPlan.create({ userId: user, projectId: project, title: 'Plan work in sessions' })
    ).id;
    const session = await seedRapid(
      THROUGH('O13'),
      {
        ...REVIEWED,
        O1: {
          calls: [
            { planId: seededPlan, call: 'supersede', why: 'this plan takes it over' },
            { planId: first, call: 'finishFirst' },
          ],
        },
      },
      planId,
    );
    const held = await planner('plan_status', { planSessionId: session.id });
    expect(held).toContain(`the commit waits on plan #${first}`);
    const finished = await h.api(user, 'PATCH', `/api/v1/plans/${first}`, {
      version: (await BoardPlan.findByPk(first))?.version,
      status: 'done',
    });
    expect(finished.status).toBe(200);
    // the planning run watches the plan it waited on, and the owner finishing it wakes the run
    await until(() =>
      runs.find(
        (entry) => entry.sessionId === plannerSession && entry.prompt.includes(`Plan #${first}`),
      ),
    );
    const committed = await planner('plan_status', { planSessionId: session.id });
    expect(committed).toContain(`Plan #${planId} is committed`);
    // the cards the planner owns itself are left unassigned, and the reply says so
    expect(committed).toContain('name you as owner and are unassigned');

    const plan = await BoardPlan.findByPk(planId);
    expect(plan?.toJSON()).toMatchObject({
      status: 'queued',
      level: 'operational',
      style: 'rapid',
      supersedesPlanId: seededPlan,
      intentSource: 'quoted',
    });
    expect(plan?.measures).toHaveLength(2);
    expect(plan?.paragraphs?.intent).toBe(OWNER_WORDS);
    // the planner's reading is stored apart from the owner's words and comes back on the plan page
    expect(plan?.intentReading).toEqual({
      reading: MISSION.reading,
      unsure: UNSURE,
      writtenAt: expect.any(String),
    });
    const page = await h.api(user, 'GET', `/api/v1/plans/${planId}`);
    expect(page.json.intentReading).toEqual(plan?.intentReading);
    expect(page.json.paragraphs.intent).toBe(OWNER_WORDS);
    expect(plan?.body).toContain('## Command and signal');
    expect(plan?.body).toContain('- C1: security');
    // the overlap calls are logged in the plan's situation
    expect(plan?.body).toContain(`plan #${seededPlan}: supersede (this plan takes it over)`);
    expect(plan?.body).toContain(`plan #${first}: finishFirst`);
    const made = await Task.findAll({
      where: {
        planId,
        title: [
          'Spike: Fifty cards in one write',
          'Card C1',
          'Card C2',
          'Card C3',
          `Docs: fix what plan #${planId} made false or missing`,
        ],
      },
    });
    const byTitle = new Map(made.map((task) => [task.title, task]));
    const { default: TaskDependency } = await import('../database/models/TaskDependency');
    const depsOf = async (title: string): Promise<Array<number>> =>
      (await TaskDependency.findAll({ where: { taskId: byTitle.get(title)?.id ?? 0 } })).map(
        (row) => row.dependsOnId,
      );
    // every card is stamped with the commit the project's default branch was on as the plan
    // committed, which accept_task compares its citations against (board/execution.ts)
    const { projectTip } = await import('../modules/board/execution');
    const tip = await projectTip(user, project);
    expect(tip).not.toBeNull();
    expect(made.map((task) => task.baseCommit)).toEqual(made.map(() => tip));
    expect(byTitle.get('Spike: Fifty cards in one write')?.status).toBe('queued');
    expect(byTitle.get('Card C2')?.status).toBe('queued');
    expect(byTitle.get('Card C1')?.status).toBe('backlog');
    expect(plan?.toJSON()).toMatchObject({ approval: 'approved', approvalTaskId: null });
    expect(committed).not.toContain('Approve plan');
    expect(
      (await Task.findAll({ where: { userId: user } })).filter((card) =>
        card.title.startsWith('Approve plan:'),
      ),
    ).toEqual([]);
    expect(byTitle.get('Card C3')?.status).toBe('backlog');
    expect(await depsOf('Card C1')).toEqual([
      byTitle.get('Spike: Fifty cards in one write')?.id ?? 0,
    ]);
    expect(await depsOf('Card C3')).toEqual([byTitle.get('Card C2')?.id ?? 0]);
    // the done criteria are text on the card: its exit test, one per line, and nothing runs them
    expect(byTitle.get('Card C1')?.exitTest).toBe('bun run test C1');
    expect(byTitle.get('Card C2')?.exitTest).toBe('bun run test C2\nthe board reads well');
    expect(byTitle.get('Card C2')?.assignedAgentId).toBeNull();
    // O12's lenses and O9's touches are on the cards
    expect(byTitle.get('Card C1')?.verifyLenses).toEqual(['security']);
    expect(byTitle.get('Card C2')?.verifyLenses).toEqual(['none']);
    expect(byTitle.get('Card C1')?.links).toEqual(['server/modules/planning']);
    expect(byTitle.get('Card C3')?.links).toEqual(['server/modules/board/plans.ts:10-30']);
    // the cards that wait are the hub's to queue once what they wait on is done (board-moves.test.ts)
    expect(byTitle.get('Card C1')?.queueWhenReady).toBe(true);
    expect(byTitle.get('Card C2')?.queueWhenReady).toBe(false);
    const docsCard = byTitle.get(`Docs: fix what plan #${planId} made false or missing`);
    expect(docsCard?.toJSON()).toMatchObject({
      status: 'backlog',
      queueWhenReady: true,
      verifyLenses: ['docs'],
      links: [
        'docs/board.md',
        'docs/planning.md',
        'server/modules/planning',
        'server/modules/board',
        'server/modules/board/plans.ts:10-30',
      ],
      exitTest: [
        "Every changed or added claim in docs/board.md cites the code it describes as path:start-end at the plan's final commit",
        'No sentence in docs/board.md describes behavior the code no longer has',
        'docs/planning.md exists and describes the contract it was added for: the plan commit contract',
        "Every changed or added claim in docs/planning.md cites the code it describes as path:start-end at the plan's final commit",
        'No sentence in docs/planning.md describes behavior the code no longer has',
        'No doc this plan did not need to change was changed',
      ].join('\n'),
    });
    expect((await depsOf(docsCard?.title ?? '')).toSorted((a, b) => a - b)).toEqual(
      ['Card C1', 'Card C2', 'Card C3']
        .map((title) => byTitle.get(title)?.id ?? 0)
        .toSorted((a, b) => a - b),
    );
    expect(plan?.body).toContain(`**Docs** (card #${docsCard?.id ?? 0}`);
    expect(await planner('plan_status', { planSessionId: session.id })).toContain('committed');
  });
});

describe('a rapid plan whose reading is unsure of nothing', () => {
  test('Medium: stores the reading with an empty unsure list, and no docs card for a plan needing none (bug: an empty unsure list refused or stored as null, so the Plan page cannot tell "the planner is sure" from "no reading was written"; a plan answering that no doc changes gets a docs card anyway, or loses the reason)', async () => {
    // everything but the read-back and the docs answer is seeded as the engine stores it (the
    // flow above and the commit's test drive them), so this test is a handful of round trips
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const planId = (
      await BoardPlan.create({ userId: user, projectId: project, title: 'Plan work in sessions' })
    ).id;
    const session = await seedRapid(
      ['R1', 'R2', 'R3', 'R4', 'R5', 'O1', 'O2', 'O3'],
      { R6: { none: true, searched: [{ where: 'code', what: 'the engine' }] } },
      planId,
    );
    await approvedOn(session.id, await session.answer('O4', MISSION));
    await storeAnswers(session.id, {
      ...Object.fromEntries(
        ['O5', 'O6', 'O8', 'O10', 'O11', 'O12'].map((key) => [key, SEEDED[key]]),
      ),
      // with nothing unknown the owner still saw the empty list; one card, owned by the planner
      O7: { spikes: [], approved: true },
      O9: { cards: [REVIEWED_CARD('C1', 'server/modules/board')] },
    });
    await session.answer('O13', {
      none: true,
      reason: 'the plan changes nothing anyone documents',
    });
    expect(await approvedOn(session.id, await session.answer('O14', { ready: true }))).toContain(
      'rapid operational questions, committed',
    );
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findAll({ where: { planId } })).map((task) => task.title)).toEqual([
      'Card C1',
    ]);
    const page = await h.api(user, 'GET', `/api/v1/plans/${planId}`);
    expect(page.json.paragraphs.execution).toContain(
      '**Docs**: no docs card, since no doc needs changing: the plan changes nothing anyone documents',
    );
    expect(page.json.intentReading).toEqual({
      reading: MISSION.reading,
      unsure: [],
      writtenAt: expect.any(String),
    });
    expect(page.json).toMatchObject({
      parentPlanId: null,
      lineKey: null,
      noParentReason: MISSION.noParentReason,
    });
  });
});

const RAPID_LINE_PARENT = (): ReturnType<typeof LINES> => {
  const [experimentLine, rapidLine] = LINES(plannerId).lines;
  return {
    ...LINES(plannerId),
    lines: [{ ...rapidLine, key: 'L0', after: [] }, experimentLine],
  } as ReturnType<typeof LINES>;
};

describe('an operational plan says which strategic plan and line it belongs under', () => {
  const placed = { ...MISSION, noParentReason: undefined };

  // A rapid session answered through O3 on a plan row, as the test above seeds it.
  const openRapid = async (): Promise<{
    session: Awaited<ReturnType<typeof start>>;
    planId: number;
  }> => {
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const planId = (
      await BoardPlan.create({ userId: user, projectId: project, title: 'Plan work in sessions' })
    ).id;
    const session = await seedRapid(
      ['R1', 'R2', 'R3', 'R4', 'R5', 'O1', 'O2', 'O3'],
      { R6: { none: true, searched: [{ where: 'code', what: 'the engine' }] } },
      planId,
    );
    return { session, planId };
  };

  // Everything after O4's approval, to the owner's approval of the draft: the commit's reply.
  const commitAfterMission = async (
    session: Awaited<ReturnType<typeof start>>,
  ): Promise<string> => {
    await storeAnswers(session.id, {
      ...Object.fromEntries(
        ['O5', 'O6', 'O8', 'O10', 'O11', 'O12'].map((key) => [key, SEEDED[key]]),
      ),
      O7: { spikes: [], approved: true },
      O9: { cards: [REVIEWED_CARD('C1', 'server/modules/board')] },
    });
    await session.answer('O13', {
      none: true,
      reason: 'the plan changes nothing anyone documents',
    });
    return approvedOn(session.id, await session.answer('O14', { ready: true }));
  };

  test("High: an O4 with no parent line and no reason is refused, a parent line must be open for a rapid child, and the committed plan is listed in that line of its parent with its line key readable (bug: a plan committed under no strategic plan and no stated reason, as plan #41 was; a child on an experiment line, or one named at O4 that plan_start would refuse; a child committed but missing from its parent's line, or with its line key lost)", async () => {
    const parentId = await seedParent(400, RAPID_LINE_PARENT());
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const parentVersion = (await BoardPlan.findByPk(parentId))?.version ?? 0;
    const { session, planId } = await openRapid();
    const unanswered = await session.answer('O4', placed);
    expect(unanswered).toContain('Answer whether this plan belongs under a strategic plan');
    expect(unanswered).toContain(`plan #${parentId}`);
    expect(unanswered).toContain('line L0');
    const onLine = { ...placed, parentPlanId: parentId, carriedIntent: [OWNER_WORDS] };
    expect(await session.answer('O4', { ...onLine, lineKey: 'L1' })).toContain(
      'plans experiment children',
    );
    expect(await session.answer('O4', { ...onLine, lineKey: 'L9' })).toContain('has no line L9');
    await approvedOn(session.id, await session.answer('O4', { ...onLine, lineKey: 'L0' }));
    expect(await commitAfterMission(session)).toContain('committed');
    expect((await BoardPlan.findByPk(planId))?.toJSON()).toMatchObject({
      parentPlanId: parentId,
      lineKey: 'L0',
      noParentReason: null,
      status: 'queued',
    });
    const parent = await BoardPlan.findByPk(parentId);
    expect(parent?.styleFields).toMatchObject({
      lines: [
        { key: 'L0', childPlanIds: [planId] },
        { key: 'L1', childPlanIds: [] },
      ],
    });
    expect(parent?.version).toBe(parentVersion + 1);
    expect((await h.api(user, 'GET', `/api/v1/plans/${planId}`)).json).toMatchObject({
      parentPlanId: parentId,
      lineKey: 'L0',
    });
    expect(
      (await h.api(user, 'GET', '/api/v1/board')).json.plans.find(
        (plan: { id: number }) => plan.id === planId,
      ),
    ).toMatchObject({ lineKey: 'L0' });
  });

  test('High: a line taken between O4 and the commit refuses the commit and leaves the plan unlinked with no cards (bug: a plan committed with its cards when the link to its line cannot be written, today skipped silently)', async () => {
    const parentId = await seedParent(400, RAPID_LINE_PARENT());
    const { session, planId } = await openRapid();
    await approvedOn(
      session.id,
      await session.answer('O4', {
        ...placed,
        parentPlanId: parentId,
        lineKey: 'L0',
        carriedIntent: [OWNER_WORDS],
      }),
    );
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const rival = await BoardPlan.create({
      userId: user,
      projectId: project,
      title: 'Rival child',
      status: 'queued',
      parentPlanId: parentId,
      lineKey: 'L0',
    });
    const parent = await BoardPlan.findByPk(parentId);
    await parent?.update({
      styleFields: {
        ...parent.styleFields,
        lines: [
          { ...RAPID_LINE_PARENT().lines[0], childPlanIds: [rival.id] },
          { ...RAPID_LINE_PARENT().lines[1], childPlanIds: [] },
        ],
      },
    });
    const refused = await commitAfterMission(session);
    expect(refused).toContain('The commit was refused');
    expect(refused).toContain(`already has child plan #${rival.id}`);
    const { default: Task } = await import('../database/models/Task');
    expect(await Task.count({ where: { planId } })).toBe(0);
    expect((await BoardPlan.findByPk(planId))?.toJSON()).toMatchObject({
      parentPlanId: null,
      lineKey: null,
      status: 'backlog',
    });
    expect((await BoardPlan.findByPk(parentId))?.styleFields).toMatchObject({
      lines: [{ key: 'L0', childPlanIds: [rival.id] }, { key: 'L1' }],
    });
  });

  test("High: a session plan_start opened on a line answers O4 with that line (bug: a line session whose plan names another parent or none, so its commit links one parent's line and records another)", async () => {
    const parentId = await seedParent(400, RAPID_LINE_PARENT());
    const { default: PlanSession } = await import('../database/models/PlanSession');
    const opened = await PlanSession.create({
      userId: user,
      agentId: plannerId,
      sessionId: plannerSession,
      sequence: 'rapid',
      parentPlanId: parentId,
      lineKey: 'L0',
    });
    await storeAnswers(opened.id, {
      ...Object.fromEntries(
        ['R1', 'R2', 'R3', 'R4', 'R5', 'O1', 'O2', 'O3'].map((key) => [key, SEEDED[key]]),
      ),
      R6: { none: true, searched: [{ where: 'code', what: 'the engine' }] },
    });
    const answer = async (given: object): Promise<string> =>
      planner('plan_answer', { planSessionId: opened.id, questionKey: 'O4', answer: given });
    expect(await answer(MISSION)).toContain('This session plans line L0');
    expect(
      await answer({
        ...placed,
        parentPlanId: parentId,
        lineKey: 'L0',
        carriedIntent: [OWNER_WORDS],
      }),
    ).toContain('blocked on the owner (O4)');
  });
});

describe('cards for work that ran before the plan committed', () => {
  const MINUTE = 60_000;
  const OPEN = Date.UTC(2026, 10, 20, 10, 0, 0);
  const at = (minutes: number): Date => new Date(OPEN + minutes * MINUTE);
  let fieldhand: number;
  let tip: string;
  let sideCommit: string;

  // A session of `agentId` dispatched by `parent`, with a run per [startMinute, endMinute | null].
  const ranSession = async (
    agentId: number,
    parent: string | null,
    spans: ReadonlyArray<readonly [number, number | null]>,
  ): Promise<string> => {
    const { default: Session } = await import('../database/models/Session');
    const { default: Run } = await import('../database/models/Run');
    const planner = await Session.findByPk(plannerSession);
    const id = crypto.randomUUID();
    await Session.create({
      id,
      accountId: planner?.accountId ?? 0,
      userId: user,
      agentId,
      projectId: project,
      parentSessionId: parent,
    });
    for (const [start, end] of spans) {
      await Run.create({
        runId: crypto.randomUUID(),
        sessionId: id,
        userId: user,
        startedAt: at(start),
        endedAt: end === null ? null : at(end),
        ...(end === null ? {} : { outcome: 'finished' as const, reply: 'done' }),
      });
    }
    return id;
  };

  const ranCard = (key: string, sessions: Array<string>, extra: object = {}): object => ({
    key,
    title: `Card ${key}`,
    owner: fieldhand,
    outcome: `${key} is built`,
    touches: [{ path: key === 'R1' ? '.claude/plans' : 'docs/board.md' }],
    ranBefore: { sessionIds: sessions, evidence: tip },
    ...extra,
  });

  const CLAIMS = [{ criterion: 'bun run test R', evidence: 'server/test/r.test.ts: 3 pass' }];

  beforeAll(async () => {
    fieldhand = await h.newAgent(user, { name: 'Fieldhand', projectIds: [project] });
    const plannerSeat = await h.newSeat(user, plannerId);
    await h.newLine(user, plannerSeat, await h.newSeat(user, fieldhand));
    const { projectTip } = await import('../modules/board/execution');
    tip = (await projectTip(user, project)) ?? '';
    const git = (args: Array<string>) =>
      Bun.spawnSync(['git', '-C', repoPath(project), ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@t',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@t',
        },
      })
        .stdout.toString()
        .trim();
    // a commit no branch holds: it exists in the repository and is not on the default branch
    sideCommit = git(['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'side']);
    expect(sideCommit).toMatch(/^[0-9a-f]{40}$/);
  });

  const answerCards = async (cards: Array<object>): Promise<string> => {
    const session = await seedRapid(THROUGH('O8'), { O2: REVIEWED['O2'], O7: REVIEWED['O7'] });
    return session.answer('O9', {
      cards: [
        { ...REVIEWED_CARD('C0', 'server/modules/planning'), waitsOn: ['S1'] },
        { ...REVIEWED_CARD('C9', 'server/modules/board'), fromParked: [parkedEntry] },
        ...cards,
      ],
    });
  };

  test('High: refuses each way the sessions or the evidence do not show finished work (bug: a card filed with times or agents the hub never recorded: a session of another owner, agent or dispatch tree, work still running, or evidence that is no commit on the default branch, each stored as a card history that lies)', async () => {
    const mine = await ranSession(fieldhand, plannerSession, [[0, 30]]);
    const asOther = await ranSession(otherId, plannerSession, [[0, 30]]);
    const outsider = await ranSession(fieldhand, leadSession, [[0, 30]]);
    const noRun = await ranSession(fieldhand, plannerSession, []);
    const open = await ranSession(fieldhand, plannerSession, [
      [0, 30],
      [40, null],
    ]);
    const refused = async (
      sessions: Array<string>,
      evidence = tip,
      extra: object = {},
    ): Promise<string> =>
      answerCards([
        ranCard('R1', sessions, { ranBefore: { sessionIds: sessions, evidence }, ...extra }),
      ]);
    const stranger = crypto.randomUUID();
    expect(await refused([stranger])).toContain(
      `session ${stranger} in ranBefore, which does not exist or is not the owner's`,
    );
    expect(await refused([asOther])).toContain(
      `ran as agent ${otherId}: name only sessions of the owner`,
    );
    expect(await refused([outsider])).toContain(`Session ${outsider}`);
    expect(await refused([outsider])).toContain('not in your dispatch tree');
    expect(await refused([noRun])).toContain('has no run record');
    expect(await refused([open])).toContain('file it without ranBefore');
    expect(await refused([mine], 'f'.repeat(40))).toContain('is not a commit in the project');
    expect(await refused([mine], sideCommit)).toContain("is not on the project's default branch");
    // the shared validators refuse it in the same answer
    expect(await refused([mine], tip, { waitsOn: ['S1'] })).toContain('cannot wait on spike S1');
    expect(
      await answerCards([
        ranCard('R1', [mine]),
        ranCard('R2', [mine], { dependsOn: [{ card: 'C9', reason: 'output', why: 'needs it' }] }),
      ]),
    ).toContain('depends on C9, which did not');
    // a session of the owner, dispatched by the planner, with its runs finished, is taken
    expect(await refused([mine])).toContain('Current question O10');
  });

  test('High: asks O10 for claims on a ranBefore card and on no other (bug: a ran-before card committed with no claims, so nothing says where its proof lives and its verifiers have nothing to check)', async () => {
    const mine = await ranSession(fieldhand, plannerSession, [[0, 30]]);
    const session = await seedRapid(THROUGH('O8'), {
      R6: NO_UNKNOWNS,
      O2: { marks: [] },
      O7: { spikes: [], approved: true },
      O9: { cards: [ranCard('R1', [mine]), REVIEWED_CARD('C1', 'server/modules/planning')] },
    });
    const checks = (first: object, second: object = {}) => ({
      checks: [
        { card: 'R1', checks: ['bun run test R'], ...first },
        { card: 'C1', checks: ['bun run test C'], ...second },
      ],
    });
    expect(await session.answer('O10', checks({}))).toContain('Card R1 ran before the plan');
    expect(await session.answer('O10', checks({ claims: [] }))).toContain('needs claims');
    expect(await session.answer('O10', checks({ claims: CLAIMS }, { claims: CLAIMS }))).toContain(
      'Card C1 did not run before the plan, so it takes no claims',
    );
    expect(await session.answer('O10', checks({ claims: CLAIMS }))).toContain(
      'Current question O11',
    );
  });

  test('High: commits the cards with their history from the run records (bug: a card of finished work that shows "inProgress under a minute" (the creation line at commit time), times typed by the planner, the planner as the actor, claims or the evidence lost, a lensed card done with no verifier round, a dependent card never queued, and a session that started a new run after O9 answered going unnoticed)', async () => {
    await allowVerifiers();
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { default: Task } = await import('../database/models/Task');
    const { default: TaskEvent } = await import('../database/models/TaskEvent');
    const { default: TaskVerification } = await import('../database/models/TaskVerification');
    const { default: Run } = await import('../database/models/Run');
    const { compilePack } = await import('../modules/board/aar');
    const planId = (
      await BoardPlan.create({ userId: user, projectId: project, title: 'Plan finished work' })
    ).id;
    // A ran 10:00 to 11:00 and again 12:00 to 12:20; B, dispatched by A, 11:30 to 13:00; C 10:30 to 11:00
    const first = await ranSession(fieldhand, plannerSession, [
      [0, 60],
      [120, 140],
    ]);
    const second = await ranSession(fieldhand, first, [[90, 180]]);
    const third = await ranSession(fieldhand, plannerSession, [[30, 60]]);
    const cards = [
      ranCard('R1', [first, second], { touches: [{ path: 'server/modules/board/plans.ts' }] }),
      ranCard('R2', [third], {
        touches: [{ path: 'docs/board.md' }],
        // a short sha is taken and the history names the full commit it resolves to
        ranBefore: { sessionIds: [third], evidence: tip.slice(0, 7) },
        dependsOn: [{ card: 'R1', reason: 'output', why: 'it builds on R1' }],
      }),
      REVIEWED_CARD('C1', 'server/modules/planning', {
        dependsOn: [{ card: 'R1', reason: 'output', why: 'it needs R1' }],
      }),
      REVIEWED_CARD('C2', 'server/modules/board', {
        dependsOn: [{ card: 'R2', reason: 'output', why: 'it needs R2' }],
      }),
    ];
    const session = await seedRapid(
      THROUGH('O13'),
      {
        ...REVIEWED,
        R6: NO_UNKNOWNS,
        O2: { marks: [] },
        O7: { spikes: [], approved: true },
        O9: { cards },
        O10: {
          checks: [
            { card: 'R1', checks: ['bun run test R1'], claims: CLAIMS },
            { card: 'R2', checks: ['bun run test R2'], claims: CLAIMS },
            { card: 'C1', checks: ['bun run test C1'] },
            { card: 'C2', checks: ['bun run test C2'] },
          ],
        },
        O12: {
          verify: [
            { card: 'R1', lenses: [], noneBecause: 'nothing to review' },
            { card: 'R2', lenses: ['security'] },
            { card: 'C1', lenses: [], noneBecause: 'nothing to review' },
            { card: 'C2', lenses: [], noneBecause: 'nothing to review' },
          ],
        },
        O13: { none: true, reason: 'the plan changes nothing anyone documents' },
      },
      planId,
    );
    // a session that started another run after O9 was answered refuses the commit, reopening O9
    const stillGoing = await Run.create({
      runId: crypto.randomUUID(),
      sessionId: third,
      userId: user,
      startedAt: at(200),
    });
    const refusedCommit = await planner('plan_status', { planSessionId: session.id });
    expect(refusedCommit).toContain('The commit was refused');
    expect(refusedCommit).toContain('file it without ranBefore');
    expect(await Task.count({ where: { planId } })).toBe(0);
    await stillGoing.update({ endedAt: at(210), outcome: 'finished', reply: 'done' });
    await session.answer('O9', { cards });
    await session.answer('O10', {
      checks: [
        { card: 'R1', checks: ['bun run test R1'], claims: CLAIMS },
        { card: 'R2', checks: ['bun run test R2'], claims: CLAIMS },
        { card: 'C1', checks: ['bun run test C1'] },
        { card: 'C2', checks: ['bun run test C2'] },
      ],
    });
    await session.answer('O12', {
      verify: [
        { card: 'R1', lenses: [], noneBecause: 'nothing to review' },
        { card: 'R2', lenses: ['security'] },
        { card: 'C1', lenses: [], noneBecause: 'nothing to review' },
        { card: 'C2', lenses: [], noneBecause: 'nothing to review' },
      ],
    });
    await session.answer('O13', {
      none: true,
      reason: 'the plan changes nothing anyone documents',
    });
    expect(await approvedOn(session.id, await session.answer('O14', { ready: true }))).toContain(
      'rapid operational questions, committed',
    );

    const made = new Map(
      (await Task.findAll({ where: { planId } })).map((task) => [task.title, task]),
    );
    const card = (title: string): InstanceType<typeof Task> => {
      const found = made.get(title);
      if (found === undefined) throw new Error(`no card ${title}`);
      return found;
    };
    const historyOf = async (title: string) =>
      (await TaskEvent.findAll({ where: { taskId: card(title).id }, order: [['id', 'ASC']] })).map(
        (event) => event.toJSON(),
      );
    // R1: no creation line; inProgress at the earliest run start by the owner agent in the first
    // session; done at the latest run end by the owner agent, with the evidence sha in the note
    const r1 = await historyOf('Card R1');
    expect(r1.map((event) => [event.fromStatus, event.toStatus])).toEqual([
      [null, 'inProgress'],
      ['inProgress', 'done'],
    ]);
    expect(r1.map((event) => event.at.toISOString())).toEqual([
      at(0).toISOString(),
      at(180).toISOString(),
    ]);
    expect(r1.map((event) => [event.actorKind, event.actorAgentId])).toEqual([
      ['agent', fieldhand],
      ['agent', fieldhand],
    ]);
    expect(r1[0]?.actorSessionId).toBe(first);
    expect(r1[0]?.note).toContain(`${first}, ${second}`);
    expect(r1[0]?.note).toContain(`filed by the planner (agent #${plannerId}`);
    expect(r1[1]?.actorSessionId).toBe(second);
    expect(r1[1]?.note).toContain(`Evidence commit ${tip}`);
    expect(card('Card R1').toJSON()).toMatchObject({
      status: 'done',
      claims: CLAIMS,
      assignedAgentId: fieldhand,
      acceptedSessionId: null,
    });
    // the after-action review reads the real time, 10:00 to 13:00
    const pack = await compilePack(user, planId);
    expect(pack.text).toContain('inProgress 3.0 h');
    // R2 has a security lens: it waits in needsReview and a verifier round was started
    const r2 = await historyOf('Card R2');
    expect(r2.map((event) => [event.fromStatus, event.toStatus])).toEqual([
      [null, 'inProgress'],
      ['inProgress', 'needsReview'],
    ]);
    expect(r2.map((event) => event.at.toISOString())).toEqual([
      at(30).toISOString(),
      at(210).toISOString(),
    ]);
    expect(r2[1]?.note).toContain(`Evidence commit ${tip}.`);
    expect(card('Card R2').toJSON()).toMatchObject({ status: 'needsReview', claims: CLAIMS });
    const rounds = await TaskVerification.findAll({ where: { taskId: card('Card R2').id } });
    expect(rounds.map((round) => [round.round, round.lens])).toEqual([[1, 'security']]);
    // the verifier session launched after the commit, with the claims
    const framing = await until(() =>
      runs.find((entry) => entry.prompt.includes(`You are verifying card #${card('Card R2').id}`)),
    );
    expect(framing.prompt).toContain(CLAIMS[0]?.evidence ?? '');
    expect(await TaskVerification.count({ where: { taskId: card('Card R1').id } })).toBe(0);
    // the dependents: C1 (on R1, done) is queued; C2 (on R2, still in review) waits
    expect(card('Card C1').status).toBe('queued');
    expect(card('Card C2').status).toBe('backlog');
    // steps are for work still to do
    const { default: TaskTodo } = await import('../database/models/TaskTodo');
    expect(await TaskTodo.count({ where: { taskId: card('Card R1').id } })).toBe(0);
    // the plan follows its cards: work has started
    expect((await BoardPlan.findByPk(planId))?.status).toBe('inProgress');
  });
});

const HARD = {
  items: [
    { what: 'Rewrite every stored plan body', kind: 'data' },
    { what: 'Charge the monthly fee', kind: 'money' },
  ],
};

// Routes the planner to R5 and answers it with items: the approval card is filed and the session waits.
const toRisk = async (): Promise<{
  session: Awaited<ReturnType<typeof start>>;
  taskId: number;
}> => {
  const session = await start();
  await session.answer('R1', KIND);
  await session.answer('R2', OBJECTIVE);
  await session.answer('R3', { quote: OWNER_WORDS });
  await session.answer('R4', SMALL);
  const filed = await session.answer('R5', HARD);
  return {
    session,
    taskId: idIn(/hard-to-undo items are on card #(\d+), blocked on the owner/, filed),
  };
};

// The owner's answer to a card blocked on them.
const ownerAnswers = async (
  taskId: number,
  move: Record<string, unknown>,
): Promise<{ status: number }> => {
  const { default: Task } = await import('../database/models/Task');
  const card = await Task.findByPk(taskId);
  return h.api(user, 'POST', `/api/v1/tasks/${taskId}/move`, { version: card?.version, ...move });
};

describe('hard-to-undo items at planning time', () => {
  test("Medium: wait once for the owner: approval goes on, rejection reopens R5 with the note (bug: R5's items going on to a plan with nobody's say (no card for the owner, or a session that goes on while it waits); the owner's approval not reaching the session; their rejection and its note not sending the agent back to R5; the card left open either way; an approval card that does not name each item)", async () => {
    const { session, taskId } = await toRisk();
    const { default: Task } = await import('../database/models/Task');
    const card = await Task.findByPk(taskId);
    expect(card?.toJSON()).toMatchObject({ status: 'blocked', blockedBy: 'owner' });
    expect(card?.blockedReason).toContain('1. Rewrite every stored plan body (data)');
    expect(card?.blockedReason).toContain('2. Charge the monthly fee (money)');
    // the session waits: another answer is refused until the owner answers
    expect(await session.answer('R6', NO_UNKNOWNS)).toContain("waits on the owner's answer");
    expect((await ownerAnswers(taskId, { to: 'inProgress', decision: 'approved' })).status).toBe(
      200,
    );
    const approved = await planner('plan_status', { planSessionId: session.id });
    expect(approved).toContain('The owner approved the hard-to-undo items; R5 stands.');
    expect(approved).toContain('Current question R6');
    expect((await Task.findByPk(taskId))?.status).toBe('done');
    const { default: PlanAnswer } = await import('../database/models/PlanAnswer');
    expect(
      (await PlanAnswer.findOne({ where: { planSessionId: session.id, questionKey: 'R5' } }))
        ?.answer,
    ).toMatchObject({ approved: true, taskId });

    const rejecting = await toRisk();
    expect(
      (
        await ownerAnswers(rejecting.taskId, {
          to: 'inProgress',
          decision: 'rejected',
          reason: 'Split the rewrite from the fee',
        })
      ).status,
    ).toBe(200);
    const rejected = await planner('plan_status', { planSessionId: rejecting.session.id });
    expect(rejected).toContain('did not approve the hard-to-undo items: Split the rewrite');
    expect(rejected).toContain('Current question R5');
    expect((await Task.findByPk(rejecting.taskId))?.status).toBe('done');
  });
});

// Routes the planner to O1 and answers it with every flagged plan called none: the plan row exists.
const filePlan = async (): Promise<{
  session: Awaited<ReturnType<typeof start>>;
  planId: number;
}> => {
  const session = await toRapid();
  const shown = await planner('plan_status', { planSessionId: session.id });
  const flagged = [...shown.matchAll(/- planId (\d+) "/g)].map((match) => Number(match[1]));
  expect(flagged).toContain(seededPlan);
  await session.answer('O1', { calls: flagged.map((planId) => ({ planId, call: 'none' })) });
  const { default: PlanSession } = await import('../database/models/PlanSession');
  return { session, planId: (await PlanSession.findByPk(session.id))?.planId ?? 0 };
};

// Cancels the plan a session made, so a test's leftover plan is not among the newest open plans the
// next O1 flags (the flags look at the newest few, and the seeded plan must stay among them).
const dropPlanOf = async (planSessionId: number): Promise<void> => {
  const { default: PlanSession } = await import('../database/models/PlanSession');
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  const planId = (await PlanSession.findByPk(planSessionId))?.planId ?? 0;
  await BoardPlan.update({ status: 'cancelled' }, { where: { id: planId } });
};

describe('a planning session abandoned before it commits', () => {
  test('High: ends the session and cancels the plan row it made (bug: an abandoned session leaving a backlog plan row behind, and a session the planner can never end)', async () => {
    const { session, planId } = await filePlan();
    const ended = await planner('plan_abandon', {
      planSessionId: session.id,
      reason: 'The work is a duplicate.',
    });
    expect(ended).toContain('The session is abandoned: The work is a duplicate. Plan #');
    const { default: PlanSession } = await import('../database/models/PlanSession');
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    expect((await PlanSession.findByPk(session.id))?.status).toBe('abandoned');
    expect((await BoardPlan.findByPk(planId))?.status).toBe('cancelled');
    expect(await planner('plan_abandon', { planSessionId: session.id, reason: 'again' })).toContain(
      'there is nothing to abandon',
    );
  });

  test("High: while the owner is asked, cancels the card (bug: an abandon while the owner's card still waits leaving the card blocked on them for good)", async () => {
    const { session, taskId } = await toRisk();
    const ended = await planner('plan_abandon', {
      planSessionId: session.id,
      reason: 'Changed my mind',
    });
    expect(ended).toContain('The session is abandoned: Changed my mind.');
    expect(ended).toContain(`Card #${taskId}, which it waited on, is cancelled.`);
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(taskId))?.status).toBe('cancelled');
  });

  test('High: after an approval was taken in, says the card is done (bug: an abandon after the owner had already approved dropping that answer, or describing the closed card as cancelled)', async () => {
    const { session, taskId } = await toRisk();
    await ownerAnswers(taskId, { to: 'inProgress', decision: 'approved' });
    const ended = await planner('plan_abandon', {
      planSessionId: session.id,
      reason: 'Not needed after all',
    });
    expect(ended).toContain(`Card #${taskId}, which it waited on, was answered first and is done.`);
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(taskId))?.status).toBe('done');
  });

  test('High: leaves the plan it cancelled cancelled while its cards close (bug: the cards cancelled with the abandoned plan flipping it back to inProgress, or to done over a card the session had already finished, instead of leaving it cancelled)', async () => {
    const { session, planId } = await filePlan();
    const { default: Task } = await import('../database/models/Task');
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    for (const status of ['done', 'queued', 'queued'] as const) {
      await Task.create({
        userId: user,
        planId,
        planSessionId: session.id,
        title: `Session card ${status}`,
        notes: 'filed by the session',
        status,
      });
    }
    const ended = await planner('plan_abandon', {
      planSessionId: session.id,
      reason: 'Changed my mind',
    });
    expect(ended).not.toContain('No plan row was cancelled');
    const after = await BoardPlan.findByPk(planId);
    expect(after?.status).toBe('cancelled');
    expect(after?.statusByHand).toBe(true);
  });

  test('High: keeps a plan with a foreign card (bug: a plan someone else put a card on cancelled under them)', async () => {
    const { session, planId } = await filePlan();
    const { default: Task } = await import('../database/models/Task');
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    try {
      await Task.create({ userId: user, planId, title: 'Owner card', notes: 'mine' });
      const ended = await planner('plan_abandon', {
        planSessionId: session.id,
        reason: 'Changed my mind',
      });
      expect(ended).toContain('No plan row was cancelled');
      expect((await BoardPlan.findByPk(planId))?.status).toBe('backlog');
    } finally {
      await dropPlanOf(session.id);
    }
  });

  test('High: keeps a plan the owner moved on from the backlog (bug: a plan the owner started work on cancelled under them because the session that made it was abandoned)', async () => {
    const { session, planId } = await filePlan();
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    try {
      await BoardPlan.update({ status: 'inProgress' }, { where: { id: planId } });
      const ended = await planner('plan_abandon', {
        planSessionId: session.id,
        reason: 'Stopping',
      });
      expect(ended).toContain('No plan row was cancelled');
      expect((await BoardPlan.findByPk(planId))?.status).toBe('inProgress');
    } finally {
      await dropPlanOf(session.id);
    }
  });

  test('High: waits for a card being written to the plan, counts it, and keeps the plan (bug: the abandon counting the cards on the plan before it locked the row, so a card being written at that moment was missed and the plan cancelled over it)', async () => {
    const { session, planId } = await filePlan();
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { inBoardTransaction } = await import('../modules/board/write');
    const { insertTask } = await import('../modules/board/tasks');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let written: () => void = () => undefined;
    const inserted = new Promise<void>((resolve) => {
      written = resolve;
    });
    let writing: Promise<unknown> = Promise.resolve();
    try {
      writing = inBoardTransaction(user, async (write) => {
        await insertTask(write, { kind: 'owner' }, { title: 'Owner card mid-write', planId });
        written();
        await held;
      });
      await inserted;
      let done = false;
      const abandoning = planner('plan_abandon', {
        planSessionId: session.id,
        reason: 'Stopping',
      }).finally(() => {
        done = true;
      });
      await Bun.sleep(100);
      expect(done).toBe(false);
      release();
      await writing;
      expect(await abandoning).toContain('No plan row was cancelled');
      expect((await BoardPlan.findByPk(planId))?.status).toBe('backlog');
    } finally {
      release();
      await writing;
      await dropPlanOf(session.id);
    }
  });
});
describe("another agent's session", () => {
  test("High: answers as a missing one (bug: one agent reading or answering another agent's planning session)", async () => {
    const session = await start();
    expect(await other('plan_status', { planSessionId: session.id })).toContain(
      `Plan session ${session.id} not found`,
    );
    expect(
      await other('plan_answer', { planSessionId: session.id, questionKey: 'R1', answer: KIND }),
    ).toContain('not found');
  });
});

const CHALLENGE = (about: string): string =>
  `This leaves out ${about}, which the plan could still get wrong`;

describe('the brainstorm before routing', () => {
  test("Medium: asks six probes in the owner's words, each challenged, and R3 quotes them (bug: a probe that stands without the owner's words or without the planner's challenge; the owner's own words on a card lost or stored as the planner's; the planner's opinion stored as the owner's words; routing reached before all six probes stand; the owner's brainstorm words left unused, so R3 invents an intent the owner already gave (a proposal accepted) or cannot quote the words they typed on a card)", async () => {
    const session = await start(planner, { brainstorm: true });
    const first = await planner('plan_status', { planSessionId: session.id });
    expect(first).toContain('Current question B1 (End state)');
    expect(await session.answer('B1', { quote: 'Build the planning engine' })).toContain(
      'Add your challenge',
    );
    expect(
      await session.answer('B1', {
        quote: 'Build the planning engine',
        challenge: CHALLENGE('who plans when the engine is down'),
      }),
    ).toContain('Current question B2');
    // a bank question, optional, answered at any point; B2 stays current
    expect(
      await session.answer('QI5', { quote: 'Keep the review step on every plan we write' }),
    ).toContain('Current question B2');

    // a draft goes to the owner, who answers in their own words instead
    const drafted = await session.answer('B2', { proposal: 'Agents plan alone and nobody asks' });
    const b2Card = idIn(
      /brainstorm question is on card #(\d+), blocked on the owner \(B2\)/,
      drafted,
    );
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(b2Card))?.blockedReason).toContain(
      'Agents plan alone and nobody asks',
    );
    const OWNER_B2 = 'Plans that skip me waste my evening reviews';
    await ownerAnswers(b2Card, { to: 'inProgress', decision: 'rejected', reason: OWNER_B2 });
    const answeredB2 = await planner('plan_status', { planSessionId: session.id });
    expect(answeredB2).toContain('B2 is reopened for your challenge alone');
    expect(answeredB2).toContain('Current question B2');
    expect(await session.answer('B2', { challenge: 'Too vague' })).toContain('at least 8 words');
    expect(
      await session.answer('B2', { challenge: CHALLENGE('which reviews cost the most') }),
    ).toContain('Current question B3');

    // an ask: the owner asks for the planner's opinion, and accepts it
    const asked = await session.answer('B3', { ask: true });
    await ownerAnswers(idIn(/is on card #(\d+)/, asked), {
      to: 'inProgress',
      decision: 'approved',
    });
    expect(await planner('plan_status', { planSessionId: session.id })).toContain(
      'The owner asked for your opinion on B3',
    );
    const OPINION = 'Half the plans need no rework after the owner reads them';
    await approvedOn(session.id, await session.answer('B3', { opinion: OPINION }));
    await session.answer('B3', { challenge: CHALLENGE('plans the owner never reads') });

    for (const [key, quote] of [
      ['B4', 'so that agents plan their own work'],
      ['B5', 'Keep the review step on every plan'],
    ] as const) {
      await session.answer(key, { quote, challenge: CHALLENGE(`what ${key} rules out`) });
    }
    const routed = await session.answer('B6', {
      quote: 'agents plan their own work',
      challenge: CHALLENGE('agents planning badly on their own'),
    });
    expect(routed).toContain('The work goes on to routing planning');
    expect(routed).toContain('Current question R1');

    const { default: PlanAnswer } = await import('../database/models/PlanAnswer');
    const stored = async (questionKey: string): Promise<unknown> =>
      (await PlanAnswer.findOne({ where: { planSessionId: session.id, questionKey } }))?.answer;
    expect(await stored('B2')).toMatchObject({
      form: 'ownerNote',
      words: OWNER_B2,
      overrode: 'Agents plan alone and nobody asks',
      challenge: CHALLENGE('which reviews cost the most'),
    });
    // the opinion the owner accepted is kept as the planner's, never as the owner's words
    expect(await stored('B3')).toMatchObject({ form: 'opinion', words: OPINION });

    await session.answer('R1', KIND);
    const r3 = await session.answer('R2', OBJECTIVE);
    expect(r3).toContain("B2 Why now (the owner's words, typed on its card): " + OWNER_B2);
    expect(r3).toContain(`Your challenge: ${CHALLENGE('which reviews cost the most')}`);
    expect(await session.answer('R3', { proposal: 'Agents plan with the owner' })).toContain(
      'answered B1 and B2 in their own words',
    );
    expect(await session.answer('R3', { quote: OWNER_B2 })).toContain('Current question R4');
    expect(await stored('R3')).toEqual({ quote: OWNER_B2, fromKey: 'B2' });
  });
});

// The org's allowed verifiers (PUT /org/verifiers), made once: one carrying the security lens, which
// O12 offers and nothing else, and one the docs lens, which the docs card O13 makes gets.
let verifiers: Promise<void> | null = null;
const allowVerifiers = async (): Promise<void> => {
  verifiers ??= (async () => {
    const { default: Agent } = await import('../database/models/Agent');
    const verifier = await h.newAgent(user, { name: 'Sec Checker', projectIds: [project] });
    await Agent.update({ verifierLens: 'security' }, { where: { id: verifier } });
    const docsVerifier = await h.newAgent(user, { name: 'Doc Checker', projectIds: [project] });
    await Agent.update({ verifierLens: 'docs' }, { where: { id: docsVerifier } });
    const allowed = await h.api(user, 'PUT', '/api/v1/org/verifiers', {
      verifierAgentIds: [verifier, docsVerifier],
    });
    expect(allowed.status).toBe(200);
  })();
  return verifiers;
};

// The answers a rapid flow gives from O2 to O14, as stored once the owner approved each checkpoint
// and the whole draft, for the commit's test.
const REVIEWED_CARD = (key: string, path: string, extra: object = {}): object => ({
  key,
  title: `Card ${key}`,
  owner: plannerId,
  outcome: `${key} is built`,
  touches: [{ path }],
  ...extra,
});
const REVIEWED: Record<string, unknown> = {
  get O2(): unknown {
    return { marks: [{ entry: parkedEntry, mark: 'fired' }] };
  },
  O3: {
    items: [
      { path: 'server/modules/board/plans.ts', note: 'writes plans' },
      { table: 'boardPlans', note: 'the plan rows' },
    ],
  },
  O4: { ...MISSION, unsure: UNSURE, approved: true },
  O5: {
    measures: [
      { kind: 'effectiveness', text: 'a plan commits with its cards' },
      { kind: 'performance', text: 'within the budget' },
    ],
  },
  get O7(): unknown {
    return {
      spikes: [
        {
          key: 'S1',
          covers: { unknown: 1 },
          title: 'Fifty cards in one write',
          owner: plannerId,
          exitQuestions: ['Does one write take fifty cards under a second?'],
          predicted: 'yes',
          timeBoxMinutes: 30,
          fallback: 'split the commit',
        },
      ],
      approved: true,
    };
  },
  get O9(): unknown {
    return {
      cards: [
        REVIEWED_CARD('C1', 'server/modules/planning', {
          waitsOn: ['S1'],
          fromParked: [parkedEntry],
        }),
        REVIEWED_CARD('C2', 'server/modules/board'),
        REVIEWED_CARD('C3', 'server/modules/board/plans.ts:10-30', {
          dependsOn: [{ card: 'C2', reason: 'sameFiles', why: 'both edit plans.ts' }],
        }),
      ],
    };
  },
  O10: {
    checks: [
      { card: 'C1', checks: ['bun run test C1'] },
      { card: 'C2', checks: ['bun run test C2', 'the board reads well'] },
      { card: 'C3', checks: ['bun run test C3'] },
    ],
  },
  O11: {
    tools: ['bun'],
    environments: [{ name: 'scratch db', createdBy: 'the harness', destroyedBy: 'its stop' }],
    outOfScope: ['the plan page'],
  },
  O12: {
    verify: [
      { card: 'C1', lenses: ['security'] },
      { card: 'C2', lenses: [], noneBecause: 'nothing to review' },
      { card: 'C3', lenses: [], noneBecause: 'nothing to review' },
    ],
  },
  get O13(): unknown {
    return {
      owner: plannerId,
      docs: [
        { path: 'docs/board.md', change: 'update', why: 'it names the plan writer' },
        { path: 'docs/planning.md', change: 'new', why: 'the plan commit contract' },
      ],
    };
  },
  O14: { ready: true, approved: true },
};

// A rapid session seeded with stored answers as the engine writes them, so each checkpoint's test
// starts at its own question instead of answering every question before it.
const SEEDED: Record<string, unknown> = {
  R1: KIND,
  R2: PLAN_OBJECTIVE,
  R3: { quote: OWNER_WORDS },
  R4: TWO_AREAS,
  R5: { none: true },
  R6: ONE_UNKNOWN,
  O1: { calls: [] },
  O2: { marks: [] },
  O3: { items: [{ table: 'boardPlans', note: 'the plan rows' }] },
  O4: { ...MISSION, approved: true },
  O5: {
    measures: [
      { kind: 'effectiveness', text: 'a plan commits' },
      { kind: 'performance', text: 'within the budget' },
    ],
  },
  O6: {
    seams: [{ seam: 'board writes', proven: 'server/test/board-http.test.ts' }],
    sharedState: 'none: the server owns every row',
  },
  O7: {
    spikes: [
      {
        key: 'S1',
        covers: { unknown: 1 },
        title: 'Fifty cards in one write',
        owner: 1,
        exitQuestions: ['Does it hold?'],
        predicted: 'yes',
        timeBoxMinutes: 30,
        fallback: 'split it',
      },
    ],
    approved: true,
  },
  O8: { ...APPROACHES, pick: 'One write', pickedBy: 'approved', approved: true },
  O9: {
    cards: [
      {
        key: 'C1',
        title: 'Card C1',
        owner: 1,
        outcome: 'C1 is built',
        touches: [{ path: 'server/modules/planning' }],
        waitsOn: ['S1'],
      },
    ],
  },
  O10: { checks: [{ card: 'C1', checks: ['bun run test C1'] }] },
  O11: { tools: ['bun'], environments: [], outOfScope: [] },
  O12: { verify: [{ card: 'C1', lenses: [], noneBecause: 'nothing to review' }] },
  O13: { none: true, reason: 'the plan changes nothing anyone documents' },
};

// Stored answers for a session, as the engine writes them once the owner approved each.
const storeAnswers = async (
  planSessionId: number,
  answers: Record<string, unknown>,
): Promise<void> => {
  const { default: PlanAnswer } = await import('../database/models/PlanAnswer');
  await PlanAnswer.bulkCreate(
    Object.entries(answers).map(([questionKey, answer]) => ({
      planSessionId,
      userId: user,
      questionKey,
      answer,
      status: 'answered' as const,
      answeredAt: new Date(),
    })),
  );
};

const seedRapid = async (
  keys: ReadonlyArray<string>,
  extra: Record<string, unknown> = {},
  planId: number | null = null,
): Promise<Awaited<ReturnType<typeof start>>> => {
  const { default: PlanSession } = await import('../database/models/PlanSession');
  const session = await PlanSession.create({
    userId: user,
    agentId: plannerId,
    sessionId: plannerSession,
    sequence: 'rapid',
    planId,
  });
  const answers = { ...Object.fromEntries(keys.map((key) => [key, SEEDED[key]])), ...extra };
  await storeAnswers(session.id, answers);
  return {
    id: session.id,
    answer: async (questionKey, answer) =>
      planner('plan_answer', { planSessionId: session.id, questionKey, answer }),
  };
};

const THROUGH = (last: string): Array<string> => {
  const order = Object.keys(SEEDED);
  return order.slice(0, order.indexOf(last) + 1);
};

describe('the intent read-back', () => {
  test("Medium: pauses at O4 for the owner, and the owner's note reopens O4 with their words (bug: O5 asked before the owner saw the reading; the owner's answers to the planner's unsure questions lost, or not sent back to rewrite the reading; the owner's B3 words ignored at O5, so the measures are the planner's invention; a reading or an unsure list over the schema's limits, or an unsure item that is a statement, stored on the plan instead of refused by name with the question asked again)", async () => {
    const B3 = { form: 'ownerNote', words: 'I will know when half the plans need no rework' };
    const session = await seedRapid(THROUGH('O3'), { B3 });
    for (const [bad, field] of [
      [{ ...MISSION, reading: 'x'.repeat(1001) }, 'reading'],
      [{ ...MISSION, unsure: ['a?', 'b?', 'c?', 'd?'] }, 'unsure'],
      [{ ...MISSION, unsure: ['The owner wants it fast'] }, 'is not a question'],
    ] as const) {
      expect(await session.answer('O4', bad)).toContain(field);
    }
    const filed = await session.answer('O4', { ...MISSION, unsure: UNSURE });
    const cardId = idIn(/intent read-back is on card #(\d+), blocked on the owner \(O4\)/, filed);
    const { default: Task } = await import('../database/models/Task');
    const reason = (await Task.findByPk(cardId))?.blockedReason ?? '';
    expect(reason).toContain(MISSION.reading);
    expect(reason).toContain(`2. ${UNSURE[1] ?? ''}`);
    expect(await session.answer('O5', SEEDED['O5'] as object)).toContain(
      "waits on the owner's answer",
    );
    const NOTE = 'One card is still a plan, and I approve only the plan';
    await ownerAnswers(cardId, { to: 'inProgress', decision: 'rejected', reason: NOTE });
    const reopened = await planner('plan_status', { planSessionId: session.id });
    expect(reopened).toContain('sent back the intent read-back (O4)');
    expect(reopened).toContain('Current question O4');
    // the rewritten reading goes to the owner again, carrying their earlier answer with it
    const again = await session.answer('O4', MISSION);
    expect(await approvedOn(session.id, again)).toContain('Current question O5');
    const { default: PlanAnswer } = await import('../database/models/PlanAnswer');
    expect(
      (await PlanAnswer.findOne({ where: { planSessionId: session.id, questionKey: 'O4' } }))
        ?.answer,
    ).toMatchObject({ ownerReplies: [NOTE], approved: true });
    expect(await session.answer('O5', SEEDED['O5'] as object)).toContain(
      "the owner answered B3 (How you'll know) in their own words",
    );
    expect(
      await session.answer('O5', {
        measures: [
          {
            kind: 'effectiveness',
            text: 'plans reworked',
            owner: ['half the plans need no rework'],
          },
          { kind: 'performance', text: 'within the budget' },
        ],
      }),
    ).toContain('Current question O6');
  });
});

describe('the unknowns and spikes check', () => {
  test("Medium: pauses at O7, and the owner adds a spike in their own words (bug: spikes standing before the owner saw them, or a cut unknown hidden from them; the owner's request for another spike lost, or a spike the planner credits to the owner in words the owner never wrote)", async () => {
    const session = await seedRapid(THROUGH('O6'));
    const filed = await session.answer('O7', {
      spikes: [],
      cut: [{ unknown: 1, why: 'the board took fifty cards last week' }],
    });
    const cardId = idIn(
      /unknowns and spikes is on card #(\d+), blocked on the owner \(O7\)/,
      filed,
    );
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(cardId))?.blockedReason).toContain(
      'unknown 1: the board took fifty cards last week',
    );
    const NOTE = 'Spike the lock time under load before anything else';
    await ownerAnswers(cardId, { to: 'inProgress', decision: 'rejected', reason: NOTE });
    expect(await planner('plan_status', { planSessionId: session.id })).toContain(
      'Current question O7',
    );
    const spike = (owner: string) => ({
      spikes: [
        {
          key: 'S9',
          covers: { owner },
          title: 'Lock time under load',
          owner: plannerId,
          exitQuestions: ['How long is the lock under load?'],
          predicted: 'under a second',
          timeBoxMinutes: 30,
          fallback: 'split the commit',
        },
      ],
      cut: [{ unknown: 1, why: 'the board took fifty cards last week' }],
    });
    expect(await session.answer('O7', spike('Spike the cache first'))).toContain(
      "not in the owner's notes",
    );
    expect(
      await approvedOn(
        session.id,
        await session.answer('O7', spike('Spike the lock time under load')),
      ),
    ).toContain('Current question O8');
  });
});

describe('the approach pick', () => {
  test("Medium: pauses at O8, and the owner picks another approach in a note (bug: the planner's pick standing without the owner's; the owner's pick in a note read as a rejection, or not recorded as theirs; a card touching what the owner's B4 answer put out of scope accepted)", async () => {
    const B4 = { form: 'quote', words: 'Do not touch server/modules/board at all' };
    const session = await seedRapid(THROUGH('O7'), { B4 });
    expect(
      await session.answer('O8', { ...APPROACHES, approaches: [APPROACHES.approaches[0]] }),
    ).toContain('at least two approaches');
    const filed = await session.answer('O8', APPROACHES);
    const cardId = idIn(/approach pick is on card #(\d+), blocked on the owner \(O8\)/, filed);
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(cardId))?.blockedReason).toContain(
      'The planner recommends "One write"',
    );
    await ownerAnswers(cardId, {
      to: 'inProgress',
      decision: 'rejected',
      reason: 'Two writes, the long lock worries me',
    });
    const picked = await planner('plan_status', { planSessionId: session.id });
    expect(picked).toContain('O8 stands');
    expect(picked).toContain('Current question O9');
    const { default: PlanAnswer } = await import('../database/models/PlanAnswer');
    expect(
      (await PlanAnswer.findOne({ where: { planSessionId: session.id, questionKey: 'O8' } }))
        ?.answer,
    ).toMatchObject({ pick: 'Two writes', pickedBy: 'owner' });
    const card = (path: string) => ({
      cards: [
        {
          ...(SEEDED['O9'] as { cards: Array<object> }).cards[0],
          owner: plannerId,
          touches: [{ path }],
        },
      ],
    });
    expect(await session.answer('O9', card('server/modules/board/plans.ts'))).toContain(
      "the owner's B4 answer rules out of scope",
    );
  });
});

describe('the owner review of the whole draft', () => {
  test("Medium: pauses before the commit, and a note naming O8 reopens it with the review (bug: a plan committing, or its cards made, before the owner saw the whole draft; the owner's note naming a question not reopening it, so the draft goes back unchanged; the review card left open; a docs card handed to an agent the planner does not lead, or an update of a doc that is not there, accepted instead of refused by name)", async () => {
    const session = await seedRapid(THROUGH('O12'));
    const BOARD = { path: 'docs/board.md', change: 'update', why: 'it names the plan writer' };
    expect(await session.answer('O13', { owner: otherId, docs: [BOARD] })).toContain(
      `The docs card's owner, agent ${otherId}, is neither you`,
    );
    expect(
      await session.answer('O13', {
        owner: plannerId,
        docs: [{ ...BOARD, path: 'docs/missing.md' }],
      }),
    ).toContain("Not in the project's workspace: docs/missing.md");
    await session.answer('O13', SEEDED['O13'] as object);
    const filed = await session.answer('O14', { ready: true });
    const cardId = idIn(/whole draft is on card #(\d+), blocked on the owner \(O14\)/, filed);
    const { default: Task } = await import('../database/models/Task');
    const card = await Task.findByPk(cardId);
    expect(card?.notes).toContain('## Execution');
    expect(card?.notes).toContain('Card C1');
    expect(await Task.count({ where: { title: 'Card C1', planSessionId: session.id } })).toBe(0);
    await ownerAnswers(cardId, {
      to: 'inProgress',
      decision: 'rejected',
      reason: 'O8: weigh batching the cards as a third approach',
    });
    const back = await planner('plan_status', { planSessionId: session.id });
    expect(back).toContain('sent back the whole draft (O14)');
    expect(back).toMatch(/- O8 reopened .*weigh batching the cards/);
    expect(back).toMatch(/- O14 reopened .*Reopened because O8 was reopened/);
    expect(back).toContain('Current question O8');
    expect((await Task.findByPk(cardId))?.status).toBe('done');
  });

  test("Medium: is refused, with no card for the owner, while the draft fails the commit checks (bug: the owner sent a rapid draft whose commit would be refused (here a card with no done criterion), which plan_answer's text tells the planner cannot happen)", async () => {
    const session = await seedRapid(THROUGH('O13'), {
      O10: { checks: [{ card: 'C1', checks: [] }] },
    });
    const refused = await session.answer('O14', { ready: true });
    expect(refused).toContain(
      'the draft cannot commit as it stands, so it does not go to the owner',
    );
    expect(refused).toContain('Card C1 has no done criterion');
    expect(refused).toContain('Revisit O10 with plan_revisit');
    expect(refused).not.toContain('blocked on the owner (O14)');
  });

  test("Medium: shows the current question with its ask and answer shape in the reply (bug: a reply that names the current question without its ask and answer shape, which plan_answer's text relies on instead of describing each question)", async () => {
    const { questionOf } = await import('../../shared/planning/sequences');
    const review = questionOf('O14');
    if (review === undefined) throw new Error('O14 is not a question');
    const session = await seedRapid(THROUGH('O12'));
    const reply = await session.answer('O13', SEEDED['O13'] as object);
    expect(reply).toContain(`Current question O14 (${review.title}): ${review.ask}`);
    expect(reply).toContain(`Answer shape: ${review.shape}`);
  });
});

// A date `days` from today, as the strategic answers take it.
const dayFromNow = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const GATES = [
  { scope: 'copy', approver: 'the owner', leadTimeDays: 2, proof: 'an approved card' },
];
const CONSTRAINTS = (amount: number, source: object = { quote: OWNER_WORDS }) => ({
  spendCap: { ...source, amount, currency: 'USD', period: 'month', committed: 0 },
  channels: ['email', 'search'],
  approvalGates: GATES,
  pauseAuthority: { who: 'the owner', within: '1 hour' },
  reallocation: 'owner',
  other: [{ kind: 'privacy', text: 'consent before any email' }],
});
const DRIVERS = { drive: 'unknown', unknown: 'Which channel brings founders who stay?' };
const POSITIONING = {
  statement: 'The hub plans with you',
  messages: [
    {
      segment: 'founders',
      copyId: 'copy/founders-v1',
      proof: [{ source: 'cited', cite: 'interviews 2026-10' }],
    },
  ],
};
const LINES = (owner: number) => ({
  lines: [
    {
      key: 'L1',
      goal: 'find the channel',
      childType: 'experiment',
      after: [],
      entry: 'the signup page tracks its source',
      exit: ['one channel beats the baseline'],
      stopRule: { when: 'three rounds find nothing', loopsTo: 'S4' },
      owner,
    },
    {
      key: 'L2',
      goal: 'scale the channel',
      childType: 'rapid',
      after: ['L1'],
      entry: 'L1 found a channel',
      exit: ['the channel runs on its own'],
      stopRule: { when: 'cost per signup doubles', loopsTo: 'S5' },
      owner,
    },
  ],
  notYet: ['paid search'],
  reviewBy: dayFromNow(30),
});

describe('a goal planned strategically', () => {
  test("High: routes to the strategic questions and commits a parent plan with its lines and no cards (bug: a goal that cannot reach a committed parent plan; a spend cap the planner sets itself (no source, or words the owner never wrote), or a proposed one standing without the owner's approval on a card; the parent written with cards, without its lines' records, cap, measures or intent, or at the wrong level and style; a strategic plan whose lines cannot be planned after the owner approved its draft at S8 (left pending, or waiting on a second card they never see))", async () => {
    const session = await start();
    await session.answer('R1', { kind: 'goal' });
    await session.answer('R2', OBJECTIVE);
    await session.answer('R3', { quote: OWNER_WORDS });
    await session.answer('R4', { areas: [{ system: 'marketing' }], agents: 1 });
    await session.answer('R5', { none: true });
    expect(await session.answer('R6', NO_UNKNOWNS)).toContain('Current question S1');
    const by = dayFromNow(200);
    await session.answer('S1', { quote: OWNER_WORDS, target: { number: 1000, unit: 'users', by } });
    expect(await session.answer('S2', CONSTRAINTS(1000, {}))).toContain('exactly one');
    expect(
      await session.answer('S2', CONSTRAINTS(1000, { quote: 'spend a thousand every month' })),
    ).toContain('S2 refused: spendCap.quote');
    const filed = await session.answer(
      'S2',
      CONSTRAINTS(1000, { proposal: 'a month of email and search tests' }),
    );
    const capCard = idIn(/proposed spend cap is on card #(\d+)/, filed);
    const { default: Task } = await import('../database/models/Task');
    const card = await Task.findByPk(capCard);
    expect(card?.blockedReason).toContain('1000 USD per month');
    const approved = await h.api(user, 'POST', `/api/v1/tasks/${capCard}/move`, {
      version: card?.version,
      to: 'inProgress',
      decision: 'approved',
    });
    expect(approved.status).toBe(200);
    expect(await planner('plan_status', { planSessionId: session.id })).toContain(
      'Current question S3',
    );
    const s3 = await planner('plan_status', { planSessionId: session.id });
    const shown = [...s3.matchAll(/- lessonId (\d+)/g)].map((match) => Number(match[1]));
    await session.answer('S3', {
      ownData: { status: 'no' },
      factSheet: { none: 'not written yet' },
      lessons: shown.map((lessonId) => ({ lessonId, mark: 'notApplicable' })),
    });
    await session.answer('S4', DRIVERS);
    await session.answer('S5', {
      objective: { kind: 'learn', text: 'learn which channel brings founders' },
      guardrails: [{ text: 'cost per signup', limit: 'under 20 USD' }],
      effectiveness: [
        {
          text: 'signups',
          baseline: { setByRound1: true },
          target: { min: 80, max: 120 },
          by,
          source: 'the app',
        },
      ],
      performance: [{ text: 'rounds run', source: 'the board' }],
    });
    await session.answer('S6', POSITIONING);
    expect(await session.answer('S7', LINES(plannerId))).toContain('Current question S8');
    const committed = await approvedOn(session.id, await session.answer('S8', { ready: true }));
    const planId = idIn(/Plan #(\d+) is committed/, committed);
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const plan = await BoardPlan.findByPk(planId);
    expect(plan?.toJSON()).toMatchObject({
      level: 'strategic',
      style: 'strategic',
      status: 'queued',
      intentSource: 'quoted',
      styleFields: {
        target: { number: 1000, unit: 'users', by },
        spendCap: { amount: 1000, currency: 'USD', period: 'month' },
        lines: [
          { key: 'L1', childType: 'experiment', childPlanIds: [] },
          { key: 'L2', childType: 'rapid', after: ['L1'], childPlanIds: [] },
        ],
        revision: 1,
      },
    });
    expect(plan?.paragraphs?.intent).toBe(OWNER_WORDS);
    expect(plan?.measures.map((measure) => measure.kind)).toEqual(['effectiveness', 'performance']);
    expect(plan?.body).toContain('L1: find the channel');
    expect(await Task.count({ where: { planId } })).toBe(0);
    expect(plan?.toJSON()).toMatchObject({ approval: 'approved', approvalTaskId: null });
    // the hold boundary stays for a parent left pending before the fold (parent.ts openLine)
    await BoardPlan.update({ approval: 'pending' }, { where: { id: planId } });
    expect(await planner('plan_start', { parentPlanId: planId, lineKey: 'L1' })).toContain(
      "awaits the owner's approval",
    );
    await BoardPlan.update({ approval: 'approved' }, { where: { id: planId } });
    const opened = await planner('plan_start', { parentPlanId: planId, lineKey: 'L1' });
    expect(opened).toContain('Current question E1');
    await planner('plan_abandon', {
      planSessionId: idIn(/Plan session (\d+)/, opened),
      reason: 'the test only opens the line',
    });
  });
});

// A committed strategic parent as the strategic commit writes it, seeded so the round's test does
// not lean on the strategic test's rows.
const seedParent = async (cap: number, lines = LINES(plannerId)): Promise<number> => {
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  const answers = {
    S2: { ...CONSTRAINTS(cap), reallocation: 'owner' },
    S4: DRIVERS,
    S6: POSITIONING,
    S7: lines,
  };
  return (
    await BoardPlan.create({
      userId: user,
      projectId: project,
      title: 'Goal: 1000 users',
      status: 'queued',
      level: 'strategic',
      style: 'strategic',
      paragraphs: { intent: OWNER_WORDS },
      body: '',
      styleFields: {
        answers,
        target: { number: 1000, unit: 'users', by: dayFromNow(200) },
        spendCap: { amount: cap, currency: 'USD', period: 'month', committed: 0 },
        lines: lines.lines.map((line) => ({
          key: line.key,
          childType: line.childType,
          after: line.after,
          owner: line.owner,
          childPlanIds: [],
        })),
        reviewBy: dayFromNow(30),
        revision: 1,
        reopened: [],
        revisions: [],
      },
    })
  ).id;
};

const roundCard = (key: string, role: string, dependsOn: Array<string>, extra: object = {}) => ({
  key,
  role,
  title: `Round card ${key}`,
  owner: plannerId,
  done: [`${key} is done`],
  dependsOn,
  ...extra,
});

describe('an experiment round on a line of the parent', () => {
  test("High: commits the round with ordered cards, and a revise reopens the parent and flags the round (bug: a line planned before the line it comes after is done, or twice at once; a round over the parent's cap (and one exactly at it refused); a cell card that runs before its setup card; the child not linked to its parent's line, or its cards made without their order; a revise that loses the old answer, leaves the version, or does not flag what was built on it, or tells the owner nothing; a round left pending after the owner approved it at E8, or written approved only by its parent's standing (the parent here is not gated at all))", async () => {
    const parentId = await seedParent(400);
    expect(await planner('plan_start', { parentPlanId: parentId, lineKey: 'L2' })).toContain(
      'comes after line L1',
    );
    const opened = await planner('plan_start', { parentPlanId: parentId, lineKey: 'L1' });
    expect(opened).toContain('Current question E1');
    expect(opened).toContain('Which channel brings founders who stay?');
    const id = idIn(/Plan session (\d+)/, opened);
    const answer = async (questionKey: string, given: object): Promise<string> =>
      planner('plan_answer', { planSessionId: id, questionKey, answer: given });
    await answer('E1', {
      learns: 'Does email beat search for founders?',
      entryHolds: 'the signup page records its source since last week',
      carriedIntent: [OWNER_WORDS],
    });
    await answer('E2', {
      cells: [
        { key: 'A', segment: 'founders', copyId: 'copy/founders-v1', channel: 'email' },
        { key: 'B', segment: 'founders', copyId: 'copy/founders-v1', channel: 'search' },
      ],
      windowDays: 14,
      sample: { directional: true },
    });
    await answer('E3', {
      readHow: 'signups per cell over the window',
      baseline: { setByThisRound: true },
      tracking: [{ what: 'signup source', inPlace: true }],
    });
    const rule = (amount: number) => ({
      promote: 'a cell doubles the other',
      iterate: 'neither leads by 20%',
      stop: 'both under 5 signups',
      roundCap: 2,
      cost: { amount, currency: 'USD' },
    });
    expect(await answer('E4', rule(400.01))).toContain("over the parent's spend cap");
    expect(await answer('E4', rule(400))).toContain('Current question E5');
    await answer('E5', {
      approvals: [{ key: 'AP1', scope: 'copy', cells: ['A', 'B'], owner: plannerId }],
    });
    const cards = (cellDeps: Array<string>) => ({
      cards: [
        roundCard('M', 'setup', []),
        roundCard('CA', 'cell', cellDeps, { cell: 'A' }),
        roundCard('CB', 'cell', ['M', 'AP1'], { cell: 'B' }),
        roundCard('R', 'readout', ['CA', 'CB']),
        roundCard('D', 'decision', ['R']),
      ],
    });
    expect(await answer('E6', cards(['AP1']))).toContain('does not wait on the setup card');
    await answer('E6', cards(['M', 'AP1']));
    expect(await answer('E7', { when: 'two rounds find nothing', loopsTo: 'S4' })).toContain(
      'Current question E8',
    );
    const reviewed = await answer('E8', { ready: true });
    expect(reviewed).toMatch(/whole draft is on card #\d+, blocked on the owner \(E8\)/);
    const committed = await approvedOn(id, reviewed);
    const childId = idIn(/Plan #(\d+) is committed/, committed);
    expect(await planner('plan_start', { parentPlanId: parentId, lineKey: 'L1' })).toContain(
      'one round at a time',
    );

    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { default: Task } = await import('../database/models/Task');
    const { default: TaskDependency } = await import('../database/models/TaskDependency');
    const child = await BoardPlan.findByPk(childId);
    expect(child?.toJSON()).toMatchObject({
      parentPlanId: parentId,
      approval: 'approved',
      approvalTaskId: null,
      level: 'operational',
      style: 'experiment',
      lineKey: 'L1',
      styleFields: { lineKey: 'L1', round: 1, roundCap: 2, cost: { amount: 400 } },
    });
    const made = child?.styleFields?.['cards'] as {
      setup: number;
      cells: Record<string, number>;
      approvals: Record<string, number>;
      readout: number;
      decision: number;
    };
    const depsOf = async (taskId: number): Promise<Array<number>> =>
      (await TaskDependency.findAll({ where: { taskId } })).map((row) => row.dependsOnId).sort();
    expect(await depsOf(made.cells['A'] ?? 0)).toEqual(
      [made.setup, made.approvals['AP1'] ?? 0].sort(),
    );
    expect(await depsOf(made.decision)).toEqual([made.readout]);
    expect((await Task.findByPk(made.setup))?.status).toBe('queued');
    expect((await Task.findByPk(made.cells['A'] ?? 0))?.status).toBe('backlog');
    expect((await Task.findByPk(made.decision))?.exitTest).toContain(
      'Decision rule, written before the test',
    );
    expect((await BoardPlan.findByPk(parentId))?.styleFields).toMatchObject({
      lines: [
        { key: 'L1', childPlanIds: [childId] },
        { key: 'L2', childPlanIds: [] },
      ],
    });

    const parentVersion = (await BoardPlan.findByPk(parentId))?.version ?? 0;
    const revised = await planner('plan_revise_parent', {
      taskId: made.decision,
      questionKey: 'S4',
      finding:
        'search brought 3 founders and email 41: the unknown is which email list, not which channel',
    });
    expect(revised).toContain(`Plan #${parentId}'s S4 is reopened, now at revision 2`);
    const parent = await BoardPlan.findByPk(parentId);
    expect(parent?.version).toBe(parentVersion + 1);
    expect(parent?.styleFields).toMatchObject({
      revision: 2,
      reopened: [{ question: 'S4', fromPlanId: childId, fromTaskId: made.decision }],
      revisions: [{ question: 'S4', revision: 1, answer: DRIVERS }],
    });
    expect(parent?.body).toContain('**Reopened** S4 (revision 2)');
    expect((await BoardPlan.findByPk(childId))?.body).toContain('**Flagged**: parent answer S4');
    expect((await Task.findByPk(made.cells['B'] ?? 0))?.notes).toStartWith('**Flagged**');
    const ownerCard = idIn(/The owner is told on card #(\d+)/, revised);
    expect((await Task.findByPk(ownerCard))?.toJSON()).toMatchObject({
      status: 'blocked',
      blockedBy: 'owner',
      planId: parentId,
    });
    // a card that is not a round's decision card reopens nothing
    expect(
      await planner('plan_revise_parent', { taskId: made.setup, questionKey: 'S4', finding: 'x' }),
    ).toContain('not the decision card');
  });
});

const PLAN_INTENT = 'Owners can export every report as CSV by Friday.';

describe('a plan an agent edits or cancels', () => {
  let BoardPlan: typeof import('../database/models/BoardPlan').default;
  let PlanSession: typeof import('../database/models/PlanSession').default;
  let Task: typeof import('../database/models/Task').default;
  let worker: Call;
  let workerRun: (typeof runs)[number];
  let stranger: number;
  let strangerProject: number;

  beforeAll(async () => {
    ({ default: BoardPlan } = await import('../database/models/BoardPlan'));
    ({ default: PlanSession } = await import('../database/models/PlanSession'));
    ({ default: Task } = await import('../database/models/Task'));
    workerRun = await run(workerId, 'worker run');
    worker = toolsOf(workerRun.options);
    stranger = await h.newUser();
    strangerProject = (await h.newHubProject(stranger, 'gamma')).id;
  });

  // A plan the worker's planning session made (the worker leads it; Lead leads the worker), with
  // the intent paragraph; `session` 'none' files it with no session, so it has no leader.
  const ledPlan = async (
    title: string,
    {
      session = 'committed',
      paragraphs = { intent: PLAN_INTENT, mission: 'Ship the CSV export' },
      userId = user,
    }: {
      session?: 'committed' | 'open' | 'none';
      paragraphs?: Record<string, string> | null;
      userId?: number;
    } = {},
  ): Promise<number> => {
    const { id } = await BoardPlan.create({
      userId,
      projectId: userId === user ? project : strangerProject,
      title,
      paragraphs,
      body: paragraphs === null ? 'A hand-written plan' : '',
    });
    if (session !== 'none') {
      await PlanSession.create({
        userId,
        sequence: 'rapid',
        status: session,
        agentId: workerId,
        sessionId: workerRun.sessionId,
        planId: id,
      });
    }
    return id;
  };

  test.each([
    { who: 'its leader', as: () => worker, plan: {}, refused: null },
    { who: 'a lead of its leader', as: () => lead, plan: {}, refused: null },
    {
      who: 'an agent outside its chain',
      as: () => other,
      plan: {},
      refused: 'is changed only by its leader',
    },
    {
      who: 'any agent, on a plan with no leader',
      as: () => lead,
      plan: { session: 'none' as const },
      refused: 'has no leader',
    },
    {
      who: 'its leader, while it is still planned',
      as: () => worker,
      plan: { session: 'open' as const },
      refused: 'is still being planned',
    },
    {
      who: "its leader, on another user's plan",
      as: () => worker,
      plan: { other: true },
      refused: 'not found',
    },
  ])(
    "High: $who: edit and cancel (bug: an agent outside the plan's chain, any agent on a plan nobody's session made, or one on another user's plan editing or cancelling it; the leader or a lead of the leader locked out; a plan still being planned changed under its session)",
    async ({ as, plan, refused }) => {
      const planId = await ledPlan(`Who may ${String(Math.random())}`, {
        ...('session' in plan ? { session: plan.session } : {}),
        ...('other' in plan ? { userId: stranger, session: 'none' as const } : {}),
      });
      const call = as();
      const edited = await call('edit_plan', { planId, version: 1, title: 'Renamed' });
      const cancelled = await call('archive_plan', { planId, reason: 'superseded by plan 9' });
      const row = await BoardPlan.findByPk(planId);
      if (refused === null) {
        expect(edited).toContain('Saved.');
        expect(cancelled).toContain('is cancelled');
        expect(row?.toJSON()).toMatchObject({ title: 'Renamed', status: 'cancelled', version: 3 });
      } else {
        expect(edited).toContain(refused);
        expect(cancelled).toContain(refused);
        expect(row?.toJSON()).toMatchObject({ status: 'backlog', version: 1 });
      }
    },
  );

  test("High: keeps the intent, takes no status, and refuses a stale version with the current plan (bug: an agent changing, dropping or adding the intent through paragraphs, or turning paragraphs off to lose it; a status or intent field reaching the write; a stale version overwriting the owner's edit, or refused without the current plan to merge into)", async () => {
    const planId = await ledPlan('Intent kept');
    const definition = (workerRun.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === 'edit_plan',
    );
    const fields = Object.keys((definition?.inputSchema ?? {}) as object);
    expect(fields).toContain('paragraphs');
    for (const field of ['status', 'intentSource', 'intentMessageId', 'intentReading']) {
      expect(fields).not.toContain(field);
    }
    for (const [paragraphs, refusal] of [
      [{ intent: 'Owners export reports.', mission: 'm' }, 'cannot change'],
      [{ mission: 'm' }, 'cannot drop'],
      [null, 'cannot drop'],
    ] as const) {
      expect(await worker('edit_plan', { planId, version: 1, paragraphs })).toContain(refusal);
    }
    // a status that reaches the handler anyway is refused by name
    expect(await worker('edit_plan', { planId, version: 1, status: 'done' })).toContain(
      'status cannot be edited',
    );
    expect(
      await worker('edit_plan', {
        planId,
        version: 1,
        paragraphs: { intent: PLAN_INTENT, mission: 'Ship the CSV and the PDF export' },
      }),
    ).toContain('version 2');
    const row = await BoardPlan.findByPk(planId);
    expect(row?.paragraphs?.intent).toBe(PLAN_INTENT);
    expect(row?.body).toContain('Ship the CSV and the PDF export');
    const stale = await lead('edit_plan', { planId, version: 1, title: 'Late' });
    expect(stale).toContain('changed since you loaded it');
    expect(stale).toContain('version 2');
    expect(stale).toContain(JSON.stringify(PLAN_INTENT));
    expect((await BoardPlan.findByPk(planId))?.title).toBe('Intent kept');
    const bare = await ledPlan('No intent', { paragraphs: { mission: 'm' } });
    expect(
      await worker('edit_plan', { planId: bare, version: 1, paragraphs: { intent: 'Mine now' } }),
    ).toContain('cannot add one');
  });

  test("High: attaches a plan to a line of a strategic plan, moves it and detaches it, the parent's record of the line kept in step (bug: a plan attached to a parent whose line it is not listed under, or a line that does not exist; a move that leaves the plan on the old line's list; a detach that leaves the child listed or the line key behind; an operational plan detached with no reason; a refused edit that still wrote the parent)", async () => {
    const parentId = await seedParent(400, RAPID_LINE_PARENT());
    const planId = await ledPlan('Attach me');
    await BoardPlan.update({ level: 'operational' }, { where: { id: planId } });
    const bystander = await ledPlan('Not strategic');
    const parentState = async (): Promise<{ version: number; lists: Array<Array<number>> }> => {
      const parent = await BoardPlan.findByPk(parentId);
      const lines = (parent?.styleFields?.['lines'] ?? []) as Array<{
        childPlanIds: Array<number>;
      }>;
      return { version: parent?.version ?? 0, lists: lines.map((line) => line.childPlanIds) };
    };
    const before = await parentState();
    expect(await worker('edit_plan', { planId, version: 1, parentPlanId: parentId })).toContain(
      'send lineKey with parentPlanId',
    );
    expect(
      await worker('edit_plan', { planId, version: 1, parentPlanId: parentId, lineKey: 'L9' }),
    ).toContain('has no line L9');
    expect(
      await worker('edit_plan', { planId, version: 1, parentPlanId: bystander, lineKey: 'L0' }),
    ).toContain('is not a committed strategic plan');
    expect(await worker('edit_plan', { planId, version: 1, lineKey: 'L0' })).toContain(
      'send parentPlanId with it',
    );
    expect(await parentState()).toEqual(before);
    expect(
      await worker('edit_plan', { planId, version: 1, parentPlanId: parentId, lineKey: 'L0' }),
    ).toContain('line L0');
    expect(await parentState()).toEqual({ version: before.version + 1, lists: [[planId], []] });
    expect(await worker('edit_plan', { planId, version: 2, lineKey: 'L1' })).toContain('line L1');
    expect(await parentState()).toEqual({ version: before.version + 2, lists: [[], [planId]] });
    expect(await worker('edit_plan', { planId, version: 3, parentPlanId: null })).toContain(
      'needs noParentReason',
    );
    expect(await parentState()).toEqual({ version: before.version + 2, lists: [[], [planId]] });
    expect(
      await worker('edit_plan', {
        planId,
        version: 3,
        parentPlanId: null,
        noParentReason: 'the work turned out to serve no strategic plan',
      }),
    ).toContain('line none');
    expect(await parentState()).toEqual({ version: before.version + 3, lists: [[], []] });
    expect((await BoardPlan.findByPk(planId))?.toJSON()).toMatchObject({
      parentPlanId: null,
      lineKey: null,
      noParentReason: 'the work turned out to serve no strategic plan',
    });
    expect(
      await worker('edit_plan', { planId, version: 4, parentPlanId: parentId, lineKey: 'L0' }),
    ).toContain('line L0');
    expect((await BoardPlan.findByPk(planId))?.noParentReason).toBeNull();
  });

  test("High: refuses while a card is open, then cancels once with the reason on the plan (bug: a plan cancelled under open cards, or the refusal not naming them; the reason not recorded on the plan; the finished listeners told twice, never, or as the user's move; a second cancel accepted; an agent's cancel not recorded as set by hand (planStatus.ts rule 6), so a card added afterwards, with a done card on the plan, moved the plan back to inProgress)", async () => {
    const planId = await ledPlan('Cancel me');
    const [open, done] = await Promise.all([
      Task.create({ userId: user, title: 'Open', projectId: project, planId, status: 'queued' }),
      Task.create({ userId: user, title: 'Done', projectId: project, planId, status: 'done' }),
    ]);
    const { onPlanFinished } = await import('../modules/board/plans');
    const told: Array<{ id: number; by: string }> = [];
    onPlanFinished((_userId, plan) => {
      if (plan.id === planId) told.push({ id: plan.id, by: plan.by });
    });
    const refused = await worker('archive_plan', { planId, reason: 'no longer needed' });
    expect(refused).toContain(`still has open cards: #${open.id}.`);
    expect(refused).not.toContain(`#${done.id}`);
    await open.update({ status: 'cancelled' });
    expect(await worker('archive_plan', { planId, reason: 'no longer needed' })).toContain(
      'is cancelled',
    );
    expect(await lead('archive_plan', { planId, reason: 'again' })).toContain('cancelled already');
    expect(told).toEqual([{ id: planId, by: `agent Worker #${workerId}` }]);
    const row = await BoardPlan.findByPk(planId);
    expect(row?.paragraphs?.commandSignal).toBe(
      `**Cancelled** by agent Worker #${workerId}: no longer needed`,
    );
    expect(row?.paragraphs?.intent).toBe(PLAN_INTENT);
    const { createTask } = await import('../modules/board/tasks');
    await createTask(user, { kind: 'owner' }, { title: 'Late card', planId, status: 'queued' });
    expect((await BoardPlan.findByPk(planId))?.toJSON()).toMatchObject({
      status: 'cancelled',
      statusByHand: true,
    });
  });

  test('Medium: read_board hides cancelled plans, read_cancelled_plans lists them by project (bug: read_board still listing cancelled plans (or hiding one asked for by id); read_cancelled_plans missing one, ignoring the project filter, or losing the reason of a plan without paragraphs (written to its body))', async () => {
    const inProject = await ledPlan('Hand-written', { paragraphs: null });
    expect(
      await worker('archive_plan', { planId: inProject, reason: 'merged into another' }),
    ).toContain('is cancelled');
    const otherProject = (await h.newHubProject(user, 'beta')).id;
    const { id: elsewhere } = await BoardPlan.create({
      userId: user,
      projectId: otherProject,
      title: 'Elsewhere',
      status: 'cancelled',
    });
    const board = await worker('read_board', { projectId: project });
    expect(board).not.toContain(`plan ${inProject} `);
    expect(board).toContain('cancelled plans not listed');
    expect(await worker('read_board', { planId: inProject })).toContain(
      `plan ${inProject} "Hand-written" (cancelled)`,
    );
    const listed = await worker('read_cancelled_plans', { projectId: project });
    expect(listed).toContain(`Plan #${inProject} "Hand-written"`);
    expect(listed).toContain(`Reason: by agent Worker #${workerId}: merged into another`);
    expect(listed).not.toContain(`Plan #${elsewhere} `);
    const other = await worker('read_cancelled_plans', { projectId: otherProject });
    expect(other).toContain(`Plan #${elsewhere} "Elsewhere"`);
    expect(other).toContain('Reason: none recorded');
    expect(other).not.toContain(`Plan #${inProject} `);
  });
});

describe('the owner asked in chat first, on a card when away', () => {
  // The planner's question for the owner in its own chat, once it is stored and open.
  const openQuestion = async (): Promise<{ id: string; text: string; options: Array<string> }> => {
    return untilFound(
      async () => {
        const listed = await h.api(user, 'GET', `/api/v1/sessions/${plannerSession}/questions`);
        return (listed.json.questions ?? []).find(
          (question: { state: string }) => question.state === 'open',
        );
      },
      { unlimited: true, intervalMs: 2 },
    );
  };
  const questionsNow = async (): Promise<Array<{ id: string; state: string; answer: unknown }>> =>
    (await h.api(user, 'GET', `/api/v1/sessions/${plannerSession}/questions`)).json.questions ?? [];
  const answerInChat = async (id: string, body: { picked: Array<number>; text: string | null }) =>
    h.api(user, 'POST', `/api/v1/questions/${id}/answer`, body);

  test("Medium: the owner's chat answer is recorded as their words and settles the call; approving works too (bug: a planning ask put to the card alone while the owner sits in the session; their chat reply lost, stored as the planner's words, or left for a plan_status call the agent is never woken for; the card left open in the Inbox after they answered in chat; the options run together in one sentence the owner has to untangle; each answer (the hub's two choices, and Other) gets its own list line)", async () => {
    const socket = h.connect(user);
    await socket.opened;
    try {
      const session = await start(planner, { brainstorm: true });
      const asking = session.answer('B1', { proposal: 'Agents plan alone and nobody asks' });
      const question = await openQuestion();
      expect(question.text).toContain('Agents plan alone and nobody asks');
      for (const option of [...question.options, 'Other']) {
        expect(question.text).toContain(`\n- **${option}**: `);
      }
      expect(question.options).toEqual(['Use the draft', 'Answer later on the card']);
      const OWNER_B1 = 'Plans that skip me waste my evening reviews';
      expect((await answerInChat(question.id, { picked: [], text: OWNER_B1 })).status).toBe(200);
      const told = await asking;
      expect(told).toContain('The owner answered in chat.');
      expect(told).toContain('B1 is reopened for your challenge alone');
      expect(told).not.toContain('you are woken');
      const { default: PlanAnswer } = await import('../database/models/PlanAnswer');
      const { default: Task } = await import('../database/models/Task');
      const stored = await PlanAnswer.findOne({
        where: { planSessionId: session.id, questionKey: 'B1' },
      });
      expect(stored?.answer).toMatchObject({ form: 'ownerNote', words: OWNER_B1, settled: true });
      const card = await Task.findOne({ where: { planSessionId: session.id } });
      expect(card?.status).toBe('done');

      // approving in chat is the same as Approve on the card: an ask turns into a request for the
      // planner's opinion
      await session.answer('B1', { challenge: CHALLENGE('who plans when the engine is down') });
      const second = session.answer('B2', { ask: true });
      const next = await untilFound(
        async () => (await questionsNow()).find((entry) => entry.state === 'open'),
        { unlimited: true, intervalMs: 2 },
      );
      await answerInChat(next.id, { picked: [0], text: null });
      expect(await second).toContain('The owner asked for your opinion on B2');
    } finally {
      await socket.close();
    }
  });

  test('Medium: with no page open, or the run ending unanswered, the card stands and the session waits (bug: a planning ask that is never put to a card when the chat settles nothing, so the session waits on no one: the owner has no page open (nothing is asked, and the call does not stand out the tool wait), or the run ends while they are asked; the card stays, the session waits on it, and the closed chat question takes no late answer)', async () => {
    const before = (await questionsNow()).length;
    const away = await start(planner, { brainstorm: true });
    const awayReply = await away.answer('B1', { proposal: 'Agents plan alone and nobody asks' });
    expect(awayReply).toContain('No hub page of the owner was open, so it was not asked in chat.');
    expect(awayReply).toContain('you are woken when the card is answered');
    expect(await questionsNow()).toHaveLength(before);

    const socket = h.connect(user);
    await socket.opened;
    try {
      const session = await start(planner, { brainstorm: true });
      const stop = new AbortController();
      const asking = toolsOf(plannerOptions, stop.signal)('plan_answer', {
        planSessionId: session.id,
        questionKey: 'B1',
        answer: { proposal: 'Agents plan alone and nobody asks' },
      });
      const question = await openQuestion();
      stop.abort();
      const told = await asking;
      expect(told).toContain('Your run ended while the owner was asked in chat');
      expect(told).toMatch(/is on card #\d+, blocked on the owner \(B1\)/);
      const closed = (await questionsNow()).find((entry) => entry.id === question.id);
      expect(closed?.state).toBe('ended');
      expect((await answerInChat(question.id, { picked: [0], text: null })).status).toBe(409);
      const { default: Task } = await import('../database/models/Task');
      const card = await Task.findOne({ where: { planSessionId: session.id } });
      expect(card?.toJSON()).toMatchObject({ status: 'blocked', blockedBy: 'owner' });
      expect(await session.answer('B2', { ask: true })).toContain("waits on the owner's answer");
    } finally {
      await socket.close();
    }
  });

  test('Medium: an answer on the card closes the chat question with the same answer and returns the call (bug: the owner answering the card on the board while the chat question is open, which leaves the call waiting out the whole tool wait and the chat question open to a second, ignored answer)', async () => {
    const socket = h.connect(user);
    await socket.opened;
    try {
      const session = await start(planner, { brainstorm: true });
      const asking = session.answer('B1', { ask: true });
      const question = await openQuestion();
      const { default: Task } = await import('../database/models/Task');
      const card = await Task.findOne({ where: { planSessionId: session.id } });
      const OWNER_B1 = 'Plans that skip me waste my evening reviews';
      await ownerAnswers(card?.id ?? 0, {
        to: 'inProgress',
        decision: 'rejected',
        reason: OWNER_B1,
      });
      const told = await asking;
      expect(told).not.toContain('in chat');
      expect(told).toContain('B1 is reopened for your challenge alone');
      const closed = (await questionsNow()).find((entry) => entry.id === question.id);
      expect(closed).toMatchObject({ state: 'answered', answer: { picked: [], text: OWNER_B1 } });
    } finally {
      await socket.close();
    }
  });
});
