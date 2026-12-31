import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { storeConversationMarker } from './storingTranscript';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { grantedHubTools } from '../modules/org/reach';
import Session from '../database/models/Session';
import { feedOf, firstCursorOf, lastStoredIdOf } from '../modules/observers/feed';
import { OBSERVER_ROLLOVER_TOKENS } from '../modules/observers/look';
import { WORDS_LOOK_INTERVAL_MS, useLookClockForTests } from '../modules/observers/lookGate';
import { observerRowOf } from '../modules/observers/store';
import { treeRootOf, treeSessionsOf } from '../modules/observers/tree';
import { startHarness } from './harness';
import type { Harness } from './harness';
import {
  dispatched,
  release,
  runs,
  settleRuns,
  stubRunner,
  textOf,
  toolsOf,
  until,
} from './turnStub';
import type { Run } from './turnStub';
import { until as untilTrue, untilFound } from './polling';

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
});

afterAll(async () => {
  await h.stop();
});

afterEach(async () => {
  await settleRuns();
});

const lookClock = { skewMs: 0 };

useLookClockForTests({
  now: () => Date.now() + lookClock.skewMs,
  after: (delayMs, run) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
});

const afterLookWindow = (): void => {
  lookClock.skewMs += WORDS_LOOK_INTERVAL_MS + 1;
};

const ENTRY_CLOCK = { value: 0 };

const entry = (type: 'user' | 'assistant', content: unknown): SessionStoreEntry =>
  ({
    type,
    uuid: crypto.randomUUID(),
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, (ENTRY_CLOCK.value += 1))).toISOString(),
    message: { role: type, content },
  }) as unknown as SessionStoreEntry;

const store = async (sessionId: string, entries: Array<SessionStoreEntry>): Promise<void> => {
  const { sessionStore } = await import('../modules/claude/sessionStore');
  await sessionStore.append({ projectKey: 'p', sessionId }, entries);
};

const sayAs = async (
  sessionId: string,
  texts: { thinking?: string; text?: string },
): Promise<void> => {
  await store(sessionId, [
    entry('assistant', [
      ...(texts.thinking === undefined ? [] : [{ type: 'thinking', thinking: texts.thinking }]),
      ...(texts.text === undefined ? [] : [{ type: 'text', text: texts.text }]),
      { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'echo CALLED_COMMAND' } },
    ]),
    entry('user', [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'SECRET_OUTPUT' }]),
  ]);
};

interface World {
  user: number;
  lead: number;
  sub: number;
  outsider: number;
  watcher: number;
  watcherSeat: number;
  leadSeat: number;
}

const worldOf = async ({ observed = true } = {}): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const dispatcherTools = ['mcp__hub__dispatch_agent', 'mcp__hub__wait_for_agents'];
  const [lead, sub, outsider, watcher] = await Promise.all([
    h.newAgent(user, { name: 'Lead', tools: dispatcherTools }),
    h.newAgent(user, { name: 'Sub', tools: ['Read'] }),
    h.newAgent(user, { name: 'Outsider', tools: ['Read'] }),
    h.newAgent(user, { name: 'Watcher', tools: ['Read', 'Bash'] }),
  ]);
  const seats = await Promise.all(
    [lead, sub, outsider, watcher].map(async (id) => h.newSeat(user, id)),
  );
  const [leadSeat = 0, subSeat = 0, , watcherSeat = 0] = seats;
  await h.newLine(user, leadSeat, subSeat, 'delegate');
  if (observed) await h.newLine(user, watcherSeat, leadSeat, 'observe');
  return { user, lead, sub, outsider, watcher, watcherSeat, leadSeat };
};

const startLead = async (world: World, tag: string): Promise<Run> => {
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  await dispatch({
    userId: world.user,
    agentId: world.lead,
    projectId: null,
    text: `GATE ${tag}`,
    attach: hubAttachOf,
  });
  return until(() => runs.find((run) => run.prompt === `GATE ${tag}`));
};

const observerSessionOf = async (world: World, rootSessionId: string): Promise<string> => {
  const key = { userId: world.user, observerAgentId: world.watcher, rootSessionId };
  return untilFound(async () => (await observerRowOf(key))?.sessionId, {
    unlimited: true,
    intervalMs: 5,
  });
};

const observerRunWith = async (observerSessionId: string, needle: string): Promise<Run> =>
  until(() =>
    runs.find((run) => run.sessionId === observerSessionId && run.prompt.includes(needle)),
  );

// the look the lead's opening message starts, which reads the feed whenever it runs: the test waits
// for it to finish, so no later word of the lead can be its read, or arrive inside its window
const afterOpeningLook = async (world: World, rootSessionId: string): Promise<void> => {
  const observerSessionId = await observerSessionOf(world, rootSessionId);
  const opening = await observerRunWith(observerSessionId, 'GATE');
  await until(() => (opening.finished ? true : undefined));
};

const observerOf = async (world: World, rootSessionId: string): Promise<Run> => {
  const observerSessionId = await observerSessionOf(world, rootSessionId);
  return until(() => runs.find((run) => run.sessionId === observerSessionId));
};

describe('observe lines in the org chart', () => {
  test("draws several observe lines from one seat and grants suggest to the observer alone [High] catches an observe line refused or stored as another kind, a back brief let onto it, the target getting the observer's tool, or an observer that may watch only one agent", async () => {
    const world = await worldOf();
    const seats = await Promise.all(
      [world.lead, world.sub, world.outsider].map(async (agentId) =>
        h
          .api(world.user, 'GET', '/api/v1/org')
          .then(
            (answer) =>
              (answer.json.seats as Array<{ id: number; agentId: number }>).find(
                (seat) => seat.agentId === agentId,
              )?.id ?? 0,
          ),
      ),
    );
    const [, subSeat = 0, outsiderSeat = 0] = seats;
    const watcherSeat = (
      (await h.api(world.user, 'GET', '/api/v1/org')).json.seats as Array<{
        id: number;
        agentId: number;
      }>
    ).find((seat) => seat.agentId === world.watcher)?.id;
    const second = await h.api(world.user, 'POST', '/api/v1/org/lines', {
      fromSeatId: watcherSeat,
      toSeatId: subSeat,
      kind: 'observe',
    });
    expect([second.status, second.json.kind, second.json.backBrief]).toEqual([
      201,
      'observe',
      false,
    ]);
    const again = await h.api(world.user, 'POST', '/api/v1/org/lines', {
      fromSeatId: watcherSeat,
      toSeatId: subSeat,
      kind: 'observe',
    });
    expect(again.status).toBe(409);
    const withBrief = await h.api(world.user, 'POST', '/api/v1/org/lines', {
      fromSeatId: watcherSeat,
      toSeatId: outsiderSeat,
      kind: 'observe',
      backBrief: true,
    });
    expect(withBrief.status).toBe(400);
    expect(await grantedHubTools(world.user, world.watcher, null)).toContain('mcp__hub__suggest');
    expect(await grantedHubTools(world.user, world.lead, null)).not.toContain('mcp__hub__suggest');
    expect(await grantedHubTools(world.user, world.sub, null)).not.toContain('mcp__hub__suggest');
  });
});

describe('the session tree', () => {
  test("keeps one root through a hand-off of the root session [High] catches a hand-off of the root giving the successor's subtree a different root, which would start a second observer for one tree", async () => {
    const world = await worldOf();
    const accountId = (
      await Session.findOne({ attributes: ['accountId'], where: { userId: world.user } })
    )?.accountId;
    const { default: Account } = await import('../database/models/Account');
    const account =
      accountId ?? (await Account.findOne({ where: { userId: world.user } }))?.id ?? 0;
    const make = async (
      parentSessionId: string | null,
      extra: Record<string, unknown> = {},
    ): Promise<string> =>
      (
        await Session.create({
          id: crypto.randomUUID(),
          userId: world.user,
          accountId: account,
          agentId: world.lead,
          parentSessionId,
          ...extra,
        })
      ).id;
    const root = await make(null);
    const successor = await make(null);
    await Session.update({ replacedBySessionId: successor }, { where: { id: root } });
    const child = await make(successor);
    const grandchild = await make(child);
    const unrelated = await make(null);
    for (const id of [root, successor, child, grandchild])
      expect(await treeRootOf(world.user, id)).toBe(root);
    expect(await treeRootOf(world.user, unrelated)).toBe(unrelated);
    expect((await treeSessionsOf(world.user, root)).map((member) => member.id).toSorted()).toEqual(
      [root, successor, child, grandchild].toSorted(),
    );
    expect(await treeRootOf(world.user + 1_000_000, child)).toBeNull();
  });
});

describe('the feed', () => {
  test('has text and thinking only, from the cursor on, and starts a first look at the last turn [High] catches a tool call or tool result reaching the feed, thinking dropped, an old row shown again after the cursor moved, or a first look that starts at the whole history', async () => {
    const world = await worldOf();
    const lead = await startLead(world, 'feed1');
    const id = lead.sessionId;
    await store(id, [entry('user', 'OLD_OWNER_MESSAGE')]);
    await sayAs(id, { text: 'OLD_ANSWER' });
    await store(id, [entry('user', 'LATEST_OWNER_MESSAGE')]);
    await sayAs(id, { thinking: 'FIRST_THOUGHT', text: 'FIRST_ANSWER' });
    const first = await feedOf(id, await firstCursorOf(id), 'Lead');
    const shown = JSON.stringify(first.lines);
    expect(shown).toContain('LATEST_OWNER_MESSAGE');
    expect(shown).toContain('FIRST_THOUGHT');
    expect(shown).toContain('FIRST_ANSWER');
    expect(shown).not.toContain('CALLED_COMMAND');
    expect(shown).not.toContain('OLD_OWNER_MESSAGE');
    expect(shown).not.toContain('OLD_ANSWER');
    expect(shown).not.toContain('SECRET_OUTPUT');
    expect(first.lines.find((line) => line.text === 'FIRST_THOUGHT')?.thinking).toBe(true);
    await sayAs(id, { text: 'SECOND_ANSWER' });
    const next = await feedOf(id, first.lastMessageId, 'Lead');
    expect(next.lines.map((line) => line.text)).toEqual(['SECOND_ANSWER']);
    const none = await feedOf(id, next.lastMessageId, 'Lead');
    expect(none).toEqual({ lastMessageId: next.lastMessageId, lines: [] });
    release('feed1');
  });
});

describe('the feed and the owner answers to the question tool', () => {
  test("shows the owner's answer to ask_user_question in order, and no tool call [High] catches an observer that never sees what the owner settled through ask_user_question, and keeps flagging it", async () => {
    const world = await worldOf();
    const lead = await startLead(world, 'feedq');
    const id = lead.sessionId;
    const cursor = await lastStoredIdOf(id);
    const asked = (): SessionStoreEntry =>
      entry('assistant', [
        { type: 'text', text: 'BEFORE_QUESTION' },
        {
          type: 'tool_use',
          id: 'ask-1',
          name: 'mcp__hub__ask_user_question',
          input: {
            kind: 'choice',
            question: 'Keep the schedule?',
            options: ['Keep it', 'Drop it'],
          },
        },
      ]);
    const answered = (): SessionStoreEntry =>
      ({
        ...entry('user', [
          {
            type: 'tool_result',
            tool_use_id: 'ask-1',
            content:
              'The owner picked one answer:\n- option 1 of 2: Keep it\nThe owner’s words for Other:\nit was a good idea',
          },
        ]),
        mcpMeta: { _meta: { 'hub/questionId': crypto.randomUUID() } },
      }) as unknown as SessionStoreEntry;
    const dispatchedCall = (): SessionStoreEntry =>
      entry('assistant', [
        {
          type: 'tool_use',
          id: 'dispatch-1',
          name: 'mcp__hub__dispatch_agent',
          input: { agentId: 15, text: 'Do card 2276 now', worktree: 'x'.repeat(50_000) },
        },
      ]);
    await store(id, [asked(), answered(), dispatchedCall()]);
    await sayAs(id, { text: 'AFTER_ANSWER' });
    const { lines } = await feedOf(id, cursor, 'Lead');
    expect(
      lines
        .filter(({ text }) => !text.startsWith('GATE'))
        .map(({ speaker, text }) => [speaker, text.split('\n')[0]]),
    ).toEqual([
      ['Lead', 'BEFORE_QUESTION'],
      ['Owner', 'The owner picked one answer:'],
      ['Lead', 'AFTER_ANSWER'],
    ]);
    const shown = JSON.stringify(lines);
    expect(shown).not.toContain('Keep the schedule?');
    expect(shown).not.toContain('Do card 2276');
    expect(shown).toContain('it was a good idea');
    expect(shown).not.toContain('SECRET_OUTPUT');
    release('feedq');
  });
});

describe('the observer run and suggest', () => {
  test("looks when a watched session says something, keeps one observer per tree, and suggests into the run [Medium] catches no observer run after a stored row, the observer fed tool output, a second observer session for one tree, two trees sharing one observer session, a feed that repeats what it showed, the observer's own suggestion coming back to it in the next feed, the observer's agent keeping a tool of its own (Bash), and a suggestion that does not reach the watched session mid-run named as the observer's", async () => {
    const world = await worldOf();
    const lead = await startLead(world, 'obs1');
    const leadTools = toolsOf(lead);
    const subId = dispatched(
      await leadTools('dispatch_agent', {
        agentId: world.sub,
        projectId: null,
        text: 'GATE obs1-sub',
      }),
    );
    afterLookWindow();
    await sayAs(lead.sessionId, { thinking: 'LEAD_THOUGHT_ONE', text: 'LEAD_TEXT_ONE' });
    const observerSessionId = await observerSessionOf(world, lead.sessionId);
    expect(observerSessionId).not.toBe(lead.sessionId);
    const observer = await observerRunWith(observerSessionId, 'LEAD_TEXT_ONE');
    expect(observer.prompt).toContain(lead.sessionId);
    expect(observer.prompt).toContain('LEAD_THOUGHT_ONE');
    expect(observer.prompt).not.toContain('SECRET_OUTPUT');
    expect((observer.options.hubTools?.tools ?? []).map((definition) => definition.name)).toEqual([
      'suggest',
    ]);
    expect(observer.options.tools).not.toContain('Bash');
    await until(() => (observer.finished ? true : undefined));

    afterLookWindow();
    await sayAs(lead.sessionId, { text: 'LEAD_TEXT_TWO' });
    const second = await observerRunWith(observerSessionId, 'LEAD_TEXT_TWO');
    expect(second.prompt).not.toContain('LEAD_TEXT_ONE');

    const suggested = await toolsOf(second)('suggest', {
      sessionId: lead.sessionId,
      text: 'Check the scope before you dispatch.',
    });
    expect(suggested.isError).toBeUndefined();
    await until(() =>
      lead.taken.some((message) =>
        JSON.stringify(message).includes('Check the scope before you dispatch.'),
      )
        ? true
        : undefined,
    );
    const delivered = JSON.stringify(lead.taken.at(-1));
    expect(delivered).toContain('A suggestion from the observer Watcher');
    expect(delivered).toContain(observer.sessionId);

    afterLookWindow();
    await sayAs(lead.sessionId, { text: 'LEAD_TEXT_THREE' });
    const third = await observerRunWith(observerSessionId, 'LEAD_TEXT_THREE');
    expect(third.prompt).not.toContain('Check the scope before you dispatch.');
    expect(
      runs.some(
        (run) =>
          run.sessionId === observerSessionId &&
          run.prompt.includes('Check the scope before you dispatch.'),
      ),
    ).toBe(false);

    const outside = await toolsOf(second)('suggest', { sessionId: subId, text: 'not watched' });
    expect(outside.isError).toBe(true);
    expect(textOf(outside)).toContain('not one of an agent your seat observes');
    const unknown = await toolsOf(second)('suggest', {
      sessionId: crypto.randomUUID(),
      text: 'nowhere',
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('not in the tree you observe');

    const otherLead = await startLead(world, 'obs2');
    const otherObserver = await observerOf(world, otherLead.sessionId);
    expect(otherObserver.sessionId).not.toBe(observer.sessionId);
    const crossTree = await toolsOf(otherObserver)('suggest', {
      sessionId: lead.sessionId,
      text: 'wrong tree',
    });
    expect(crossTree.isError).toBe(true);
    expect(textOf(crossTree)).toContain('not in the tree you observe');
    release('obs1');
    release('obs2');
    release('obs1-sub');
  });

  test('passes a suggestion on to the successor of a handed-off session [High] catches a suggestion to a handed-off session lost on a session that no longer works, instead of its successor', async () => {
    const world = await worldOf();
    const lead = await startLead(world, 'obs3');
    await sayAs(lead.sessionId, { text: 'BEFORE_HAND_OFF' });
    const observer = await observerOf(world, lead.sessionId);
    const successor = (
      await Session.create({
        id: crypto.randomUUID(),
        userId: world.user,
        accountId: (await Session.findByPk(lead.sessionId))?.accountId ?? 0,
        agentId: world.lead,
        parentSessionId: null,
        noProject: true,
      })
    ).id;
    await storeConversationMarker(successor);
    await Session.update({ replacedBySessionId: successor }, { where: { id: lead.sessionId } });
    const suggested = await toolsOf(observer)('suggest', {
      sessionId: lead.sessionId,
      text: 'Look again.',
    });
    expect(suggested.isError).toBeUndefined();
    expect(textOf(suggested)).toContain(successor);
    release('obs3');
  });

  test('replaces an observer session at 60,000 context tokens with one that remembers its suggestions [Medium] catches an observer session that grows without bound over a long tree, or a fresh one that forgets what was already suggested and repeats it, or loses its cursors and shows the whole tree again', async () => {
    const world = await worldOf();
    const lead = await startLead(world, 'obs4');
    await afterOpeningLook(world, lead.sessionId);
    afterLookWindow();
    await sayAs(lead.sessionId, { text: 'ROLL_TEXT_ONE' });
    const firstSessionId = await observerSessionOf(world, lead.sessionId);
    const first = await observerRunWith(firstSessionId, 'ROLL_TEXT_ONE');
    await until(() => (first.finished ? true : undefined));
    await toolsOf(first)('suggest', { sessionId: lead.sessionId, text: 'ROLL_SUGGESTION' });
    await Session.update(
      { contextTokens: OBSERVER_ROLLOVER_TOKENS - 1 },
      { where: { id: firstSessionId } },
    );
    afterLookWindow();
    await sayAs(lead.sessionId, { text: 'ROLL_TEXT_KEPT' });
    await observerRunWith(firstSessionId, 'ROLL_TEXT_KEPT');
    await until(() => (first.finished ? true : undefined));
    await Session.update(
      { contextTokens: OBSERVER_ROLLOVER_TOKENS },
      { where: { id: firstSessionId } },
    );
    afterLookWindow();
    await sayAs(lead.sessionId, { text: 'ROLL_TEXT_TWO' });
    const fresh = await until(() => runs.find((run) => run.prompt.includes('ROLL_TEXT_TWO')));
    expect(fresh.sessionId).not.toBe(firstSessionId);
    expect(fresh.prompt).toContain('ROLL_SUGGESTION');
    expect(fresh.prompt).not.toContain('ROLL_TEXT_ONE');
    const key = {
      userId: world.user,
      observerAgentId: world.watcher,
      rootSessionId: lead.sessionId,
    };
    await untilTrue(async () => (await observerRowOf(key))?.sessionId === fresh.sessionId, {
      tries: 501,
      intervalMs: 10,
      what: 'the fresh observer row',
    });
    release('obs4');
  });

  test('looks mid-turn at most once per 3 minutes, and a turn that settles looks at once at everything since the last look [Medium] catches a look per stored message while a turn runs, or a settled turn whose words stored inside the window are never looked at', async () => {
    const world = await worldOf();
    const lead = await startLead(world, 'obs5');
    await afterOpeningLook(world, lead.sessionId);
    afterLookWindow();
    await sayAs(lead.sessionId, { text: 'WINDOW_TEXT_ONE' });
    const observerSessionId = await observerSessionOf(world, lead.sessionId);
    const first = await observerRunWith(observerSessionId, 'WINDOW_TEXT_ONE');
    await until(() => (first.finished ? true : undefined));
    const looksBefore = runs.filter((run) => run.sessionId === observerSessionId).length;
    await sayAs(lead.sessionId, { text: 'WINDOW_TEXT_TWO' });
    await sayAs(lead.sessionId, { text: 'WINDOW_TEXT_THREE' });
    await Bun.sleep(200);
    expect(runs.filter((run) => run.sessionId === observerSessionId)).toHaveLength(looksBefore);
    release('obs5');
    const settled = await observerRunWith(observerSessionId, 'WINDOW_TEXT_TWO');
    expect(settled.prompt).toContain('WINDOW_TEXT_THREE');
    expect(settled.prompt).not.toContain('WINDOW_TEXT_ONE');
  });
});

const RULING_COUNT = 100;
const RULING_TEXT_LENGTH = 3_000;
const TOTAL_CAP = 40_000;

const questionAnswer = (text: string): SessionStoreEntry =>
  ({
    ...entry('user', [{ type: 'tool_result', tool_use_id: 'ask-1', content: text }]),
    mcpMeta: { _meta: { 'hub/questionId': crypto.randomUUID() } },
  }) as unknown as SessionStoreEntry;

const handOff = async (world: World, sessionId: string): Promise<string> => {
  const { handOffSession } = await import('../modules/sessions/handOff');
  const successor = await handOffSession(world.user, sessionId, {
    state: 'HANDOFF_STATE_TEXT',
    remaining: 'HANDOFF_REMAINING_TEXT',
    traps: 'HANDOFF_TRAPS_TEXT',
  });
  const first = await until(() => runs.find((run) => run.sessionId === successor.id));
  await store(successor.id, [entry('user', first.prompt)]);
  return successor.id;
};

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;

describe('the rulings a fresh observer is given', () => {
  test("gives a new observer every ruling the owner typed or answered on a card across a chain of hand-offs, as the owner's, once each, and never the hand-off's own text [Medium] catches an observer that re-raises what the owner settled sessions back, a hand-off's conversation shown as the owner's words, and a rollover observer that is given none", async () => {
    const world = await worldOf({ observed: false });
    const first = (await startLead(world, 'rulings-chain')).sessionId;
    await store(first, [entry('user', 'RULING_TYPED_FIRST_SESSION')]);
    await store(first, [
      entry('assistant', [
        {
          type: 'tool_use',
          id: 'ask-1',
          name: 'mcp__hub__ask_user_question',
          input: { kind: 'choice', question: 'Which?', options: ['x', 'y'] },
        },
      ]),
      questionAnswer('The owner picked one answer:\n- option 1 of 2: RULING_CARD_FIRST_SESSION'),
    ]);
    await store(first, [
      { ...entry('user', 'TASK_NOTICE_NOT_TYPED'), origin: { kind: 'task-notification' } },
    ] as unknown as Array<SessionStoreEntry>);
    await sayAs(first, { text: 'FIRST_SESSION_REPLY' });
    await store(first, [entry('user', 'RULING_TYPED_LAST_IN_FIRST_SESSION')]);
    const second = await handOff(world, first);
    await store(second, [entry('user', 'RULING_TYPED_SECOND_SESSION')]);
    await sayAs(second, { text: 'SECOND_SESSION_REPLY' });
    const third = await handOff(world, second);
    await sayAs(third, { text: 'THIRD_SESSION_REPLY' });
    await h.newLine(world.user, world.watcherSeat, world.leadSeat, 'observe');
    await store(third, [entry('user', 'RULING_TYPED_THIRD_SESSION')]);
    await sayAs(third, { text: 'THIRD_SESSION_NEWEST' });
    const observerSessionId = await observerSessionOf(world, first);
    const observer = await observerRunWith(observerSessionId, 'THIRD_SESSION_NEWEST');
    for (const ruling of [
      'RULING_TYPED_FIRST_SESSION',
      'RULING_CARD_FIRST_SESSION',
      'RULING_TYPED_LAST_IN_FIRST_SESSION',
      'RULING_TYPED_SECOND_SESSION',
    ]) {
      expect(occurrences(observer.prompt, ruling)).toBe(1);
      expect(observer.prompt).toMatch(
        new RegExp(`(?:^|\\n)Owner[^\\n]*(?:\\n- [^\\n]*)?${ruling}`),
      );
    }
    expect(observer.prompt).not.toContain('HANDOFF_STATE_TEXT');
    expect(observer.prompt).not.toContain('TASK_NOTICE_NOT_TYPED');
    await until(() => (observer.finished ? true : undefined));

    await Session.update(
      { contextTokens: OBSERVER_ROLLOVER_TOKENS },
      { where: { id: observerSessionId } },
    );
    afterLookWindow();
    await sayAs(third, { text: 'THIRD_SESSION_AFTER_ROLLOVER' });
    const rolled = await until(() =>
      runs.find((run) => run.prompt.includes('THIRD_SESSION_AFTER_ROLLOVER')),
    );
    expect(rolled.sessionId).not.toBe(observerSessionId);
    for (const ruling of [
      'RULING_TYPED_FIRST_SESSION',
      'RULING_CARD_FIRST_SESSION',
      'RULING_TYPED_LAST_IN_FIRST_SESSION',
      'RULING_TYPED_SECOND_SESSION',
      'RULING_TYPED_THIRD_SESSION',
    ]) {
      expect(occurrences(rolled.prompt, ruling)).toBe(1);
    }
    release('rulings-chain');
  });

  test('keeps the rulings within the size bound and drops the oldest whole rulings first [High] catches a long chain whose rulings grow the first message of an observer without limit, or a cut that drops the newest rulings instead of the oldest', async () => {
    const world = await worldOf({ observed: false });
    const first = (await startLead(world, 'rulings-bound')).sessionId;
    await store(
      first,
      Array.from({ length: RULING_COUNT }, (_, number) =>
        entry(
          'user',
          `RULING_NUMBER_${number} ${'x'.repeat(RULING_TEXT_LENGTH)} END_NUMBER_${number}`,
        ),
      ),
    );
    await sayAs(first, { text: 'BOUND_REPLY' });
    await h.newLine(world.user, world.watcherSeat, world.leadSeat, 'observe');
    await store(first, [entry('user', 'LATEST_TYPED_IN_NORMAL_FEED')]);
    await sayAs(first, { text: 'BOUND_NEWEST' });
    const observer = await observerRunWith(await observerSessionOf(world, first), 'BOUND_NEWEST');
    expect(observer.prompt.length).toBeLessThan(TOTAL_CAP + 8_000);
    expect(observer.prompt).toContain(`RULING_NUMBER_${RULING_COUNT - 1} `);
    expect(observer.prompt).not.toContain('RULING_NUMBER_0 ');
    expect(observer.prompt).not.toContain('END_NUMBER_');
    expect(observer.prompt).toMatch(/\d+ older rulings omitted/);
    release('rulings-bound');
  });
});
