import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { grantedHubTools } from '../modules/org/reach';
import Session from '../database/models/Session';
import { feedOf, firstCursorOf, lastStoredIdOf } from '../modules/observers/feed';
import { updateHubSettings } from '../modules/settings/hubSettings';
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
}

const worldOf = async (): Promise<World> => {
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
  await h.newLine(user, watcherSeat, leadSeat, 'observe');
  return { user, lead, sub, outsider, watcher };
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
  for (;;) {
    const found = await observerRowOf(key);
    if (found !== null) return found.sessionId;
    await Bun.sleep(5);
  }
};

const observerRunWith = async (observerSessionId: string, needle: string): Promise<Run> =>
  until(() =>
    runs.find((run) => run.sessionId === observerSessionId && run.prompt.includes(needle)),
  );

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

describe('the feed and the owner words in tool results', () => {
  test("shows the owner's answer to a question and the owner's mid-turn messages in order, and no tool call [High] catches an observer that never sees what the owner settled through ask_user_question or said mid-turn, and keeps flagging it", async () => {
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
    const midTurnResult = (): SessionStoreEntry =>
      entry('user', [
        {
          type: 'tool_result',
          tool_use_id: 'dispatch-1',
          content: [
            { type: 'text', text: 'SECRET_OUTPUT dispatched' },
            {
              type: 'text',
              text: "<system-reminder>\nThe user sent a new message while you were working:\nMID_TURN_OWNER_WORDS\n\nIMPORTANT: After completing your current task, you MUST address the user's message above. Do not ignore it.\n</system-reminder>",
            },
          ],
        },
      ]);
    const queued = (): SessionStoreEntry =>
      ({
        type: 'attachment',
        uuid: crypto.randomUUID(),
        timestamp: new Date(Date.UTC(2026, 0, 1, 1, 0, (ENTRY_CLOCK.value += 1))).toISOString(),
        attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'QUEUED_OWNER_WORDS' },
      }) as unknown as SessionStoreEntry;
    await store(id, [asked(), answered(), dispatchedCall(), midTurnResult(), queued()]);
    await sayAs(id, { text: 'AFTER_ANSWER' });
    const { lines } = await feedOf(id, cursor, 'Lead');
    expect(
      lines
        .filter(({ text }) => !text.startsWith('GATE'))
        .map(({ speaker, text }) => [speaker, text.split('\n')[0]]),
    ).toEqual([
      ['Lead', 'BEFORE_QUESTION'],
      ['Owner', 'The owner picked one answer:'],
      ['Owner', 'MID_TURN_OWNER_WORDS'],
      ['Owner', 'QUEUED_OWNER_WORDS'],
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
    await Session.update({ replacedBySessionId: successor }, { where: { id: lead.sessionId } });
    const suggested = await toolsOf(observer)('suggest', {
      sessionId: lead.sessionId,
      text: 'Look again.',
    });
    expect(suggested.isError).toBeUndefined();
    expect(textOf(suggested)).toContain(successor);
    release('obs3');
  });

  test('replaces an observer session past the context limit with one that remembers its suggestions [Medium] catches an observer session that grows without bound over a long tree, or a fresh one that forgets what was already suggested and repeats it, or loses its cursors and shows the whole tree again', async () => {
    const world = await worldOf();
    const lead = await startLead(world, 'obs4');
    await sayAs(lead.sessionId, { text: 'ROLL_TEXT_ONE' });
    const firstSessionId = await observerSessionOf(world, lead.sessionId);
    const first = await observerRunWith(firstSessionId, 'ROLL_TEXT_ONE');
    await until(() => (first.finished ? true : undefined));
    await toolsOf(first)('suggest', { sessionId: lead.sessionId, text: 'ROLL_SUGGESTION' });
    await Session.update({ contextTokens: 900_000 }, { where: { id: firstSessionId } });
    await updateHubSettings({ contextNudgeTokens: 100_000 });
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
    for (let tries = 0; (await observerRowOf(key))?.sessionId !== fresh.sessionId; tries += 1) {
      expect(tries).toBeLessThan(500);
      await Bun.sleep(10);
    }
    release('obs4');
  });
});
