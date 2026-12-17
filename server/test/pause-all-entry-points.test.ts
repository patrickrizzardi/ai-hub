import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { chainOf, release, runs, settleRuns, stubRunner, textOf, toolsOf, until } from './turnStub';

/*
 * Pause all means no agent runs (Chief, 2026-12-16: an engineer was "CLEARLY still working" under a
 * banner saying everything was paused). Every way a run can start, over the real app, database,
 * dispatch and turns with the agent runner stubbed (turnStub.ts): while Pause all stands, an idle
 * session started no run for the owner's message, a hub message (card and plan watch wakes, observer
 * wakes, CI and run-watch wakes and the scheduler's send all go through sendHubMessage), a worker's
 * report to its lead, or a lead's dispatch of a new agent or follow-up; each waits and starts on Resume
 * all. High tier: it decides whether an agent may run.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
});

afterAll(async () => {
  await settleRuns();
  await h.stop();
});

const pauseAllOf = async (user: number): Promise<void> => {
  expect((await h.api(user, 'POST', '/api/v1/pause-all/pause')).status).toBe(200);
};

const resumeAllOf = async (user: number): Promise<void> => {
  expect((await h.api(user, 'POST', '/api/v1/pause-all/resume')).status).toBe(200);
};

const quiet = async (): Promise<void> => {
  await Bun.sleep(60);
};

describe('High: Pause all lets no run start, whichever way one would', () => {
  test('High: an idle session runs nothing for an owner message, a hub message or a run-watch wake, until Resume all', async () => {
    const { user, lead, root } = await chainOf(h, 'pe1');
    const { dispatch, hubAttachOf, sendHubMessage } = await import('../modules/sessions/dispatch');
    const { runWatchDeps } = await import('../modules/sessions/runWatchDelivery');
    release('pe1-l');
    release('pe1-a');
    release('pe1-r');
    await until(() => (runs.filter((run) => run.finished).length >= 3 ? true : undefined));
    await pauseAllOf(user);
    const before = runs.length;
    await dispatch({
      userId: user,
      sessionId: lead.sessionId,
      text: 'owner says',
      attach: hubAttachOf,
    });
    await sendHubMessage(user, lead.sessionId, 'hub says (watch wake)', null);
    await runWatchDeps.deliver(user, lead.sessionId, 'run ended');
    await quiet();
    expect(runs.length).toBe(before);
    await resumeAllOf(user);
    await until(() => (runs.length > before ? true : undefined));
    const started = runs.slice(before).filter((run) => run.sessionId === lead.sessionId);
    expect(started.length).toBeGreaterThan(0);
    const text = started
      .flatMap((run) => run.taken.map((message) => JSON.stringify(message.message.content)))
      .join('\n');
    for (const said of ['owner says', 'hub says (watch wake)', 'run ended']) {
      expect(text).toContain(said);
    }
    expect(root.sessionId).not.toBe(lead.sessionId);
  });

  test("High: a worker's report to its idle lead, a new agent and a follow-up to a finished worker start nothing until Resume all", async () => {
    const { user, root, lead, asker, project, agents } = await chainOf(h, 'pe2');
    release('pe2-r');
    await until(() => (root.finished ? true : undefined));
    await pauseAllOf(user);
    const before = runs.length;
    release('pe2-a');
    await until(() => (asker.finished ? true : undefined));
    await quiet();
    expect(runs.length).toBe(before);
    const answer = await toolsOf(lead)('dispatch_agent', {
      agentId: agents.asker,
      projectId: project,
      text: 'pe2-new-agent',
    });
    const newId = /^sessionId: (\S+)/.exec(textOf(answer))?.[1] ?? '';
    expect(newId).not.toBe('');
    await toolsOf(lead)('dispatch_agent', { sessionId: asker.sessionId, text: 'pe2-follow-up' });
    release('pe2-l');
    await quiet();
    expect(runs.slice(before).filter((run) => run.prompt.includes('pe2-'))).toEqual([]);
    expect(runs.some((run) => run.sessionId === newId)).toBe(false);
    await resumeAllOf(user);
    await until(() => runs.find((run) => run.sessionId === newId));
    await until(() =>
      runs.find((run) => run.sessionId === asker.sessionId && run.prompt.includes('pe2-follow-up')),
    );
  });
});
