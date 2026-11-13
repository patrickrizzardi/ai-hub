import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import Task from '../database/models/Task';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Hub suggestions (board/hubSuggestions.ts, claude/tools/suggestions.ts, the owner's
 * /hub-suggestions routes): the real app and database, with the agent runner replaced by a stub, the
 * agent's tool called through the handler its run was given and the owner's side over HTTP.
 * Medium tier: one flow, with the refusals a caller handles differently along the way. High tier
 * (authorization): another user's suggestion answers 404 on every route. Run with the compose stack
 * up: see harness.ts.
 */

const runs: Array<{ sessionId: string; options: RunOptions }> = [];

const stubRunner: typeof startTurn = (_prompt, session, options, { emit }) => {
  runs.push({ sessionId: session.id, options });
  const done = (async () => {
    await Bun.sleep(5);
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
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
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
  return { send: () => null, cancel: () => undefined, done };
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
});

afterAll(async () => {
  await h.stop();
});

type Suggest = (input: Record<string, unknown>) => Promise<ToolText>;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

// A session of a new agent holding suggest_hub_change, and that run's tool as the CLI calls it.
const startAgent = async (
  user: number,
  name: string,
  project: number,
  tools: Array<string> = ['Read', 'mcp__hub__suggest_hub_change'],
): Promise<Suggest> => {
  const agentId = await h.newAgent(user, { name, tools, projectIds: [project] });
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: user,
    agentId,
    projectId: project,
    text: `${name} run`,
    attach: hubAttachOf,
  });
  for (;;) {
    const run = runs.find((candidate) => candidate.sessionId === sessionId);
    if (run !== undefined) {
      return async (input) => {
        const definition = (run.options.hubTools?.tools ?? []).find(
          (candidate: HubToolDefinition) => candidate.name === 'suggest_hub_change',
        );
        if (definition === undefined) throw new Error('the run has no suggest_hub_change');
        return (await definition.handler(input, {
          signal: new AbortController().signal,
        })) as ToolText;
      };
    }
    await Bun.sleep(2);
  }
};

const idOf = (text: string): number => Number(/Hub suggestion (\d+)/.exec(text)?.[1]);
const urlOf = (id: number): string => `/api/v1/hub-suggestions/${id}`;

const toolDescription = {
  kind: 'toolDescription',
  title: 'record_lesson <b>misleads</b> & </notes> hides',
  body: 'It does not say a lesson cannot be edited.',
  targetTool: 'record_lesson',
};

describe('hub suggestions', () => {
  // Medium tier. Bug caught: a sixth open suggestion from one agent stored (the cap not held, or
  // held per call and not per agent), a targetTool that is no hub tool stored, an archive with no
  // reason let through, a card made without marking the suggestion filed (or filed without its
  // card), a second card made from a filed suggestion, agent text reaching the card unescaped, or
  // an agent's suggestion never reaching the owner's open clients.
  test('an agent files up to five, the owner archives one and makes a card from another', async () => {
    const user = await h.newUser();
    await h.newAccount(user);
    const project = await h.newProject(user, 'alpha');
    const suggest = await startAgent(user, 'Writer', project);
    const socket = h.connect(user);
    await socket.opened;

    const unknown = await suggest({ ...toolDescription, targetTool: 'no_such_tool' });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('must be the name of a hub tool');

    const filed: Array<number> = [];
    for (const n of [1, 2, 3, 4, 5]) {
      filed.push(
        idOf(textOf(await suggest({ ...toolDescription, title: `${toolDescription.title} ${n}` }))),
      );
    }
    const [first, second] = filed;
    await socket.next(
      (m) => m.kind === 'hubSuggestion' && m.row.id === first && m.row.status === 'open',
    );
    await socket.close();

    const sixth = await suggest(toolDescription);
    expect(sixth.isError).toBe(true);
    expect(textOf(sixth)).toContain("Lessons page's Hub suggestions tab");

    const listed = await h.api(user, 'GET', '/api/v1/hub-suggestions?status=open');
    expect(listed.json.map((row: { id: number }) => row.id)).toEqual([...filed].reverse());
    expect(listed.json[0]).toMatchObject({
      kind: 'toolDescription',
      targetTool: 'mcp__hub__record_lesson',
      taskId: null,
      version: 1,
    });

    const bare = await h.api(user, 'PATCH', urlOf(first ?? 0), { version: 1, status: 'archived' });
    expect(bare.status).toBe(400);
    const archived = await h.api(user, 'PATCH', urlOf(first ?? 0), {
      version: 1,
      status: 'archived',
      reason: 'Said already in the description',
    });
    expect(archived.json).toMatchObject({
      status: 'archived',
      statusReason: 'Said already in the description',
      version: 2,
    });
    // an archived suggestion no longer counts against the cap
    expect(textOf(await suggest(toolDescription))).toContain('recorded as open');

    const made = await h.api(user, 'POST', `${urlOf(second ?? 0)}/card`, {
      version: 1,
      projectId: project,
    });
    expect(made.status).toBe(200);
    expect(made.json).toMatchObject({ status: 'filed', version: 2, taskProjectId: project });
    const card = await Task.findByPk(made.json.taskId);
    expect(card).toMatchObject({ projectId: project, status: 'backlog', planId: null });
    // the title is plain text: `&` and ordinary tags read as written, a hub tag is neutralised
    expect(card?.title).toBe('record_lesson <b>misleads</b> & &lt;/notes> hides 2');
    expect(card?.notes).toContain('It does not say a lesson cannot be edited.');
    expect(card?.notes).toContain('Kind: Tool description');
    expect(card?.notes).toContain('Target tool: mcp__hub__record_lesson');
    expect(card?.notes).toContain('Suggested by: Writer');

    const again = await h.api(user, 'POST', `${urlOf(second ?? 0)}/card`, {
      version: 2,
      projectId: project,
    });
    expect(again.status).toBe(409);
    expect(again.json.current).toMatchObject({ id: second, status: 'filed', taskId: card?.id });
    expect(await Task.count({ where: { userId: user } })).toBe(1);

    const stale = await h.api(user, 'PATCH', urlOf(first ?? 0), { version: 1, status: 'open' });
    expect(stale.status).toBe(409);
    expect(stale.json.current).toMatchObject({ id: first, status: 'archived', version: 2 });
  });

  // High tier (authorization). Bug caught: another user reading, archiving or making a card from
  // the owner's suggestion, or being listed it; a card made in another user's project.
  test('another user cannot list, read, archive or file a card from the owner suggestion', async () => {
    const owner = await h.newUser();
    await h.newAccount(owner);
    const project = await h.newProject(owner, 'alpha');
    const suggest = await startAgent(owner, 'Writer', project);
    const id = idOf(textOf(await suggest(toolDescription)));

    const stranger = await h.newUser();
    const theirProject = await h.newProject(stranger, 'theirs');
    expect((await h.api(stranger, 'GET', '/api/v1/hub-suggestions')).json).toEqual([]);
    expect((await h.api(stranger, 'GET', urlOf(id))).status).toBe(404);
    const archive = { version: 1, status: 'archived', reason: 'Mine now' };
    expect((await h.api(stranger, 'PATCH', urlOf(id), archive)).status).toBe(404);
    const card = { version: 1, projectId: theirProject };
    expect((await h.api(stranger, 'POST', `${urlOf(id)}/card`, card)).status).toBe(404);

    // the owner cannot put a card on another user's board either, and nothing is filed by trying
    const elsewhere = await h.api(owner, 'POST', `${urlOf(id)}/card`, card);
    expect(elsewhere.status).toBe(400);
    expect((await h.api(owner, 'GET', urlOf(id))).json).toMatchObject({
      status: 'open',
      taskId: null,
      version: 1,
    });
    expect(await Task.count({ where: { userId: stranger } })).toBe(0);
  });
});
