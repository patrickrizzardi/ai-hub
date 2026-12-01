import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { textOf as messageText } from '../modules/claude/turnInput';
import { createNodeDefinition } from '../modules/toolchains/definitions/node';
import { createGoDefinition } from '../modules/toolchains/definitions/go';
import { ToolchainsError } from '../modules/toolchains/errors';
import type { ToolchainDefinition } from '../modules/toolchains/definition';
import type { Registry } from '../modules/toolchains/registry';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * An agent's request for a toolchain (toolchain_request: claude/tools/toolchainRequest.ts, the op in
 * sessions/toolchainRequests.ts, the kind in toolchains/toolchainRequestSpec.ts) through the real app,
 * database and hub tools, with the agent runner replaced by a stub whose turn stays open, so the tool
 * is called the way the CLI calls it while the owner decides over HTTP. High tier (authorization:
 * what an approval attaches to the owner's project): a request filed, approved and rejected, every
 * refusal, and the switch that withdraws a request each have a test. Every test builds its own
 * owner, so no request of one reaches another.
 */

interface Run {
  sessionId: string;
  options: RunOptions;
  // what was sent into the running turn, and the first message
  sent: Array<string>;
  prompt: string;
  cancel: () => void;
}

const runs: Array<Run> = [];

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  if (openingId !== undefined)
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  const ended = Promise.withResolvers<boolean>();
  const run: Run = {
    sessionId: session.id,
    options,
    sent: [],
    prompt: newestText(prompt),
    cancel: () => ended.resolve(true),
  };
  runs.push(run);
  const done = (async () => {
    const cancelled = await ended.promise;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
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
    };
  })();
  return {
    send: (message) => {
      run.sent.push(messageText(message));
      return crypto.randomUUID();
    },
    cancel: () => ended.resolve(true),
    done,
  };
};

let h: Harness;
const api = '/api/v1';

const registryOf = (definitions: ReadonlyArray<ToolchainDefinition>): Registry => ({
  list: () => definitions,
  get: (name) => {
    const found = definitions.find((one) => one.name === name);
    if (found === undefined) {
      throw new ToolchainsError(`No toolchain "${name}"`, 'notFound', 'unknownToolchain');
    }
    return found;
  },
  find: (name) => definitions.find((one) => one.name === name) ?? null,
});

// Node is on with these versions allowed; Go has a version allowed but is switched off.
const NODE_VERSIONS = ['26.1.0', '26.2.0', '26.3.0', '26.4.0', '26.5.0', '26.6.0', '26.7.0'];
const GO_VERSION = '1.26.0';

beforeAll(async () => {
  const { useToolchainsForTests } = await import('../modules/toolchains/toolchains');
  const { createVersionChecker } = await import('../modules/toolchains/versions');
  const { createInstaller } = await import('../modules/toolchains/install');
  useToolchainsForTests({
    registry: registryOf([
      createNodeDefinition({ dist: 'http://127.0.0.1:9/dist' }),
      createGoDefinition({ site: 'http://127.0.0.1:9', downloads: 'http://127.0.0.1:9' }),
    ]),
    checker: createVersionChecker(),
    installer: createInstaller({ root: mkdtempSync(join(tmpdir(), 'toolchain-request-')) }),
  });
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  const { sequelize } = await import('../database/models');
  await sequelize.query(
    `INSERT INTO "toolchainSettings" ("toolchain", "enabled") VALUES ('node', true), ('go', false)
     ON CONFLICT ("toolchain") DO UPDATE SET "enabled" = EXCLUDED."enabled"`,
  );
  for (const [toolchain, version] of [
    ...NODE_VERSIONS.map((one) => ['node', one] as const),
    ['go', GO_VERSION] as const,
  ]) {
    await sequelize.query(
      `INSERT INTO "toolchainVersions" ("toolchain", "version", "verified") VALUES ($1, $2, true)
       ON CONFLICT DO NOTHING`,
      { bind: [toolchain, version] },
    );
  }
});

afterAll(async () => {
  for (const run of runs) run.cancel();
  await h.stop();
});

// Polls the hub's own state, never a timer standing in for it.
const until = async <T>(find: () => Promise<T | undefined> | T | undefined): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

interface World {
  user: number;
  project: number;
  agent: number;
  sessionId: string;
  run: Run;
}

const startSession = async (
  user: number,
  agent: number,
  project: number | null,
): Promise<{ sessionId: string; run: Run }> => {
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: user,
    agentId: agent,
    projectId: project,
    text: 'Build the crate.',
    attach: hubAttachOf,
  });
  const run = await until(() => runs.find((candidate) => candidate.sessionId === sessionId));
  return { sessionId, run };
};

// An owner with a project, and an agent of theirs with a session open in it.
const world = async (): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const agent = await h.newAgent(user, { name: 'Builder', projectIds: [project] });
  const { sessionId, run } = await startSession(user, agent, project);
  return { user, project, agent, sessionId, run };
};

const requestTool = (run: Run): HubToolDefinition | undefined =>
  (run.options.hubTools?.tools ?? []).find(
    (candidate: HubToolDefinition) => candidate.name === 'toolchain_request',
  );

// The tool called as the CLI calls it; `isError` is set on a refusal.
const ask = async (run: Run, input: Record<string, unknown>): Promise<ToolText> => {
  const tool = requestTool(run);
  if (tool === undefined) throw new Error('the run has no toolchain_request');
  return (await tool.handler(input, {})) as ToolText;
};

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

interface RequestView {
  id: number;
  kind: string;
  status: string;
  targetId: number | null;
  decisionNote: string | null;
  stale: boolean;
  replacedById: number | null;
  proposed: {
    name: string;
    agentId: number;
    projectId: number;
    projectName: string;
    toolchain: string;
    toolchainLabel: string;
    version: string;
  };
}

const requestOf = async (user: number, id: number): Promise<RequestView> => {
  const response = await h.api(user, 'GET', `${api}/library-changes/${id}`);
  expect(response.status).toBe(200);
  return response.json as RequestView;
};

const idOf = (answer: ToolText): number => {
  const found = /request (\d+)/.exec(textOf(answer));
  if (found?.[1] === undefined) throw new Error(`no request number in: ${textOf(answer)}`);
  return Number(found[1]);
};

const decide = (user: number, id: number, action: 'approve' | 'reject', body?: object) =>
  h.api(user, 'POST', `${api}/library-changes/${id}/${action}`, body);

const picksOf = async (w: { user: number; project: number }): Promise<Array<string>> =>
  (
    (await h.api(w.user, 'GET', `${api}/projects/${w.project}/toolchains`)).json.picks as Array<{
      toolchain: string;
      version: string;
    }>
  ).map(({ toolchain, version }) => `${toolchain} ${version}`);

// What a session was told by the hub: into its running turn, or as the message of a new one.
const toldOf = async (sessionId: string, words: string): Promise<string> =>
  until(() => {
    for (const run of runs.filter((candidate) => candidate.sessionId === sessionId)) {
      const text = [run.prompt, ...run.sent].find((sent) => sent.includes(words));
      if (text !== undefined) return text;
    }
    return undefined;
  });

// A refused call: the tool answers an error whose text is what the agent reads.
const refusal = async (run: Run, input: Record<string, unknown>): Promise<string> => {
  const result = await ask(run, input);
  expect(result['isError']).toBe(true);
  return textOf(result);
};

describe('toolchain_request', () => {
  // High tier. Bug caught: a tool an agent does not have by default; a request that is not in the
  // Inbox, or filed for a project the agent did not run in, or a call that waits for the owner; a
  // second request that leaves the first waiting (an agent has one at a time).
  test('files a request for the session’s project, answers at once, and a new request replaces the waiting one', async () => {
    const w = await world();
    const first = await ask(w.run, {
      toolchain: 'node',
      version: '26.1.0',
      reason: 'Build the front end',
    });
    expect(textOf(first)).toStartWith(`Submitted as request ${idOf(first)}`);
    expect(textOf(first)).toContain('The decision reaches you later as a message from the hub');
    const request = await requestOf(w.user, idOf(first));
    expect(request).toMatchObject({ kind: 'toolchain', status: 'pending', stale: false });
    expect(request.proposed).toMatchObject({
      name: 'Node.js 26.1.0 for project alpha',
      agentId: w.agent,
      projectId: w.project,
      projectName: 'alpha',
      toolchain: 'node',
      version: '26.1.0',
    });
    const listed = (await h.api(w.user, 'GET', `${api}/library-changes`)).json as Array<{
      id: number;
    }>;
    expect(listed.map(({ id }) => id)).toContain(request.id);
    // nothing is attached before the owner decides
    expect(await picksOf(w)).toEqual([]);

    const second = await ask(w.run, { toolchain: 'node', version: '26.2.0', reason: 'Newer' });
    expect(textOf(second)).toContain(`It replaced your earlier request ${request.id}`);
    expect(await requestOf(w.user, request.id)).toMatchObject({
      status: 'replaced',
      replacedById: idOf(second),
    });
    expect((await requestOf(w.user, idOf(second))).status).toBe('pending');
  });

  // High tier. Bug caught: an approval that attaches nothing, or replaces the picks the project had
  // instead of adding to them; a request that stays pending after it; an agent never told; the
  // project's id not kept as the request's target.
  test('approving attaches the toolchain, keeps the picks the project has, and tells the agent', async () => {
    const w = await world();
    expect(
      (
        await h.api(w.user, 'PUT', `${api}/projects/${w.project}/toolchains`, {
          picks: [{ toolchain: 'node', version: '26.3.0' }],
        })
      ).status,
    ).toBe(200);
    const id = idOf(
      await ask(w.run, { toolchain: 'node', version: '26.4.0', reason: 'Test on the next one' }),
    );
    const approved = await decide(w.user, id, 'approve');
    expect(approved.status).toBe(200);
    expect(approved.json).toMatchObject({ status: 'approved', targetId: w.project });
    expect((await picksOf(w)).toSorted()).toEqual(['node 26.3.0', 'node 26.4.0']);

    const told = await toldOf(w.sessionId, `Your toolchain request ${id}`);
    expect(told).toContain('was approved by the owner: the toolchain is attached to the project');
    expect(told).toContain('mounted when your next step starts');
    expect(told).toContain('This message is from the hub, not from the user.');
    // a decided request cannot be decided again
    expect((await decide(w.user, id, 'approve')).status).toBe(409);
  });

  // High tier. Bug caught: a rejection that attaches the toolchain, or loses the owner's note on its
  // way to the agent.
  test('rejecting with a note attaches nothing and the agent gets the note', async () => {
    const w = await world();
    const id = idOf(await ask(w.run, { toolchain: 'node', version: '26.5.0', reason: 'Why not' }));
    const rejected = await decide(w.user, id, 'reject', { note: 'Use the one in the image.' });
    expect(rejected.status).toBe(200);
    expect(rejected.json).toMatchObject({
      status: 'rejected',
      decisionNote: 'Use the one in the image.',
    });
    expect(await picksOf(w)).toEqual([]);
    const told = await toldOf(w.sessionId, `Your toolchain request ${id}`);
    expect(told).toContain('was rejected by the owner; nothing was attached');
    expect(told).toContain("The user's note:\nUse the one in the image.");
  });

  // High tier. Bug caught: a request for a toolchain or version the owner does not offer accepted
  // (it would attach something the settings refuse), or refused with no hint of what is available.
  test('an unknown toolchain, an unknown version and a switched-off toolchain are refused, naming what is available', async () => {
    const w = await world();
    const unknownToolchain = await refusal(w.run, {
      toolchain: 'cobol',
      version: '1.0.0',
      reason: 'Legacy',
    });
    expect(unknownToolchain).toContain('Unknown toolchain "cobol"');
    expect(unknownToolchain).toContain('Node.js (toolchain "node"): 26.1.0, 26.2.0');
    const unknownVersion = await refusal(w.run, {
      toolchain: 'node',
      version: '1.0.0',
      reason: 'Old',
    });
    expect(unknownVersion).toContain('Unknown Node.js version "1.0.0"');
    expect(unknownVersion).toContain('Available: Node.js');
    const off = await refusal(w.run, { toolchain: 'go', version: GO_VERSION, reason: 'Go' });
    expect(off).toContain('Go is switched off in Settings › Toolchains');
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    expect(await LibraryChange.count({ where: { userId: w.user, kind: 'toolchain' } })).toBe(0);
  });

  // High tier. Bug caught: a request for what the project has attached already filed (the owner is
  // asked to approve nothing).
  test('a toolchain version the project has attached already is refused', async () => {
    const w = await world();
    await h.api(w.user, 'PUT', `${api}/projects/${w.project}/toolchains`, {
      picks: [{ toolchain: 'node', version: '26.6.0' }],
    });
    expect(
      await refusal(w.run, { toolchain: 'node', version: '26.6.0', reason: 'Need it' }),
    ).toContain('Node.js 26.6.0 is attached to project alpha already');
  });

  // High tier. Bug caught: a session in no project asking for a toolchain (there is nothing to
  // attach it to), or a blank reason accepted.
  test('a session with no project, and a blank reason, are refused', async () => {
    const w = await world();
    const loose = await startSession(w.user, w.agent, null);
    expect(
      await refusal(loose.run, { toolchain: 'node', version: '26.7.0', reason: 'Need it' }),
    ).toContain('this session has no project');
    expect(await refusal(w.run, { toolchain: 'node', version: '26.7.0', reason: '   ' })).toContain(
      'reason',
    );
  });

  // High tier. Bug caught: the cap of 25 waiting changes per agent not applying to this kind.
  test('an agent with 25 changes waiting is refused', async () => {
    const w = await world();
    const { sequelize } = await import('../database/models');
    // the cap counts the cards the agent wrote to (libraryChangeAuthors), so each row has its author
    await sequelize.query(
      `WITH "made" AS (
         INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
         SELECT $1, $2, 'rule', 'create', jsonb_build_object('name', 'rule ' || n), 'why'
           FROM generate_series(1, 25) AS n
         RETURNING "id"
       )
       INSERT INTO "libraryChangeAuthors" ("userId", "changeId", "proposerAgentId", "reason")
       SELECT $1, "id", $2, 'why' FROM "made"`,
      { bind: [w.user, w.agent] },
    );
    expect(
      await refusal(w.run, { toolchain: 'node', version: '26.7.0', reason: 'Need it' }),
    ).toContain('25 changes waiting');
  });

  // High tier. Bug caught: an approval that attaches a toolchain the owner switched off after the
  // request, or one that is refused and then lost (it must stay pending, flagged stale).
  test('an approval is refused while the toolchain is switched off, and the request stays pending', async () => {
    const w = await world();
    const id = idOf(await ask(w.run, { toolchain: 'node', version: '26.7.0', reason: 'Build' }));
    // the switch itself refuses while projects pick the toolchain, so the setting is written under it
    const { sequelize } = await import('../database/models');
    const setEnabled = async (enabled: boolean): Promise<void> => {
      await sequelize.query(
        `UPDATE "toolchainSettings" SET "enabled" = $1 WHERE "toolchain" = 'node'`,
        {
          bind: [enabled],
        },
      );
    };
    await setEnabled(false);
    try {
      const refused = await decide(w.user, id, 'approve');
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.json)).toContain('switched off');
      expect(await requestOf(w.user, id)).toMatchObject({ status: 'pending', stale: true });
      expect(await picksOf(w)).toEqual([]);
    } finally {
      await setEnabled(true);
    }
    expect((await decide(w.user, id, 'approve')).status).toBe(200);
    expect(await picksOf(w)).toEqual(['node 26.7.0']);
  });

  // High tier. Bug caught: asking still possible after the owner switched it off for the agent; a
  // waiting request not withdrawn, or its agent not told; another user's agent reachable.
  test('the owner’s switch off refuses the next call, withdraws the waiting request and tells the agent', async () => {
    const w = await world();
    const id = idOf(await ask(w.run, { toolchain: 'node', version: '26.1.0', reason: 'Build' }));
    const setting = `${api}/agents/${w.agent}/toolchain-request-setting`;
    expect((await h.api(w.user, 'GET', setting)).json).toEqual({
      agentId: w.agent,
      canAsk: true,
      optedOutAt: null,
      withdrawnRequestIds: [],
    });
    const off = await h.api(w.user, 'PUT', setting, { canAsk: false });
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ canAsk: false, withdrawnRequestIds: [id] });
    expect(await requestOf(w.user, id)).toMatchObject({ status: 'withdrawn' });
    expect(await toldOf(w.sessionId, `Your toolchain request ${id}`)).toContain(
      'was withdrawn because the owner switched off asking for toolchains',
    );
    expect(
      await refusal(w.run, { toolchain: 'node', version: '26.1.0', reason: 'Build' }),
    ).toContain('The owner switched off asking for toolchains for this agent');
    expect((await decide(w.user, id, 'approve')).status).toBe(409);

    expect((await h.api(w.user, 'PUT', setting, { canAsk: true })).json).toMatchObject({
      canAsk: true,
      withdrawnRequestIds: [],
    });
    expect(
      textOf(await ask(w.run, { toolchain: 'node', version: '26.1.0', reason: 'Build' })),
    ).toStartWith('Submitted as request');
    expect((await h.api(w.user, 'PUT', setting, { canAsk: 'no' })).status).toBe(400);

    const stranger = await h.newUser();
    expect((await h.api(stranger, 'GET', setting)).status).toBe(404);
    expect((await h.api(stranger, 'PUT', setting, { canAsk: false })).status).toBe(404);
  });

  // High tier (authorization). Bug caught: another user deciding, or reading, a request.
  test('another user cannot read or decide a request', async () => {
    const w = await world();
    const id = idOf(await ask(w.run, { toolchain: 'node', version: '26.1.0', reason: 'Build' }));
    const stranger = await h.newUser();
    expect((await h.api(stranger, 'GET', `${api}/library-changes/${id}`)).status).toBe(404);
    expect((await decide(stranger, id, 'approve')).status).toBe(404);
    expect((await requestOf(w.user, id)).status).toBe('pending');
  });
});
