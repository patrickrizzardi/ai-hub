import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import type { startTurn, TurnPrompt } from '../modules/claude/execute';
import { startHarness } from './harness';
import type { Harness } from './harness';

interface RunnerCall {
  prompt: TurnPrompt;
  sessionId: string;
  resume: boolean;
}

const calls: Array<RunnerCall> = [];

const stubRunner: typeof startTurn = (prompt, session) => {
  calls.push({ prompt, sessionId: session.id, resume: session.resume === true });
  return {
    send: () => null,
    cancel: () => undefined,
    done: Promise.resolve({
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    }),
  };
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
});

afterAll(async () => {
  await h.stop();
});

const blocksOf = (prompt: TurnPrompt): Array<string> =>
  (typeof prompt === 'string' ? [prompt] : prompt).map((message) =>
    typeof message === 'string' ? message : message.text,
  );

const callsOf = (sessionId: string): Array<RunnerCall> =>
  calls.filter((call) => call.sessionId === sessionId);

describe('a hand-off successor whose first run stored no conversation', () => {
  test('High: a hand-off successor whose first run stored nothing is started with its rebuilt first message (card #3664), not blank, and resumes after; any other session with no conversation is refused', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { default: SessionMessage } = await import('../database/models/SessionMessage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const { dispatch } = await import('../modules/sessions/dispatch');
    const { hubAttachOf } = await import('../modules/sessions/hubAttach');
    const { handOffSession } = await import('../modules/sessions/handOff');
    const { NoConversationError } = await import('../modules/sessions/handOffRevival');

    const user = await h.newUser();
    await h.newAccount(user);
    const project = await h.api(user, 'POST', '/api/v1/projects', { name: 'Work' });
    const projectId = project.json.id as number;
    const agent = await h.api(user, 'POST', '/api/v1/agents', {
      name: 'Helper',
      definition: 'You are Helper.',
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read'],
      ruleIds: [],
      runbookIds: [],
      roleIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
      projectIds: [projectId],
    });
    const agentId = agent.json.id as number;
    const send = async (
      target: { sessionId: string } | { agentId: number; projectId: number },
      text: string,
    ) => dispatch({ userId: user, ...target, text, skipRelevance: true, attach: hubAttachOf });
    const settled = async (): Promise<void> => {
      await Bun.sleep(100);
    };

    const predecessor = await send({ agentId, projectId }, 'build the login page');
    await settled();
    const handoff = { state: 'login page half built', remaining: 'finish the form', traps: 'none' };
    const entries: Array<SessionStoreEntry> = [
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'use the existing form component' },
      },
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'handing off now' },
            { type: 'tool_use', id: 'hand', name: 'mcp__hub__hand_off', input: handoff },
          ],
        },
      },
    ];
    await sessionStore.append({ projectKey: 'unused', sessionId: predecessor }, entries);

    const { id: successor } = await handOffSession(user, predecessor, handoff);
    await settled();
    const [original] = callsOf(successor);
    expect(original?.resume).toBe(false);
    // the first run died before the CLI stored anything
    await SessionMessage.destroy({ where: { sessionId: successor } });

    await send({ sessionId: successor }, 'carry on please');
    await settled();
    const [, revived] = callsOf(successor);
    expect(revived?.resume).toBe(false);
    const [first, waiting, ...rest] = blocksOf(revived?.prompt ?? []);
    expect([first]).toEqual(blocksOf(original?.prompt ?? []));
    expect(first).toContain('login page half built');
    expect(first).toContain('use the existing form component');
    expect(waiting).toBe('carry on please');
    expect(rest).toEqual([]);

    await send({ sessionId: successor }, 'and then?');
    await settled();
    const [, , resumed] = callsOf(successor);
    expect(resumed?.resume).toBe(true);
    expect(blocksOf(resumed?.prompt ?? [])).toEqual(['and then?']);

    const plain = await send({ agentId, projectId }, 'hello');
    await settled();
    await SessionMessage.destroy({ where: { sessionId: plain } });
    const callsBefore = calls.length;
    const refusal = await send({ sessionId: plain }, 'still there?').catch(
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(NoConversationError);
    expect(calls.length).toBe(callsBefore);
    expect((await Session.findByPk(plain))?.replacedBySessionId).toBeNull();
  });
});
