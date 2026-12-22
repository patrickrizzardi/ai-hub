import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { HubOps } from '../modules/claude/tools/contract';
import { HEAD_SHA, realBrowser, startDriverFixture } from './browserDriverFixture';
import type { DriverFixture } from './browserDriverFixture';
import { startHarness } from './harness';
import type { Harness } from './harness';

const BROWSER_TOOLS = [
  'mcp__hub__browser_start_drive',
  'mcp__hub__browser_navigate',
  'mcp__hub__browser_snapshot',
  'mcp__hub__browser_click',
  'mcp__hub__browser_type',
  'mcp__hub__browser_screenshot',
  'mcp__hub__browser_run_script',
  'mcp__hub__browser_end_drive',
] as const;

type BrowserTool = (typeof BROWSER_TOOLS)[number];

interface ToolAnswer {
  text: string;
  error: boolean;
  images: Array<{ mimeType: string; data: string }>;
}

interface Caller {
  sessionId: string;
  call: (tool: BrowserTool, input?: Record<string, unknown>) => Promise<ToolAnswer>;
}

let h: Harness;
let fixture: DriverFixture;

const callerOf = async (agentTools: Array<string>): Promise<Caller> => {
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const { default: Session } = await import('../database/models/Session');
  const agentId = await h.newAgent(fixture.userId, { name: 'Driver', tools: agentTools });
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: await h.newAccount(fixture.userId),
    userId: fixture.userId,
    agentId,
    projectId: fixture.projectId,
    noProject: false,
  });
  const limits = { toolTimeoutMs: 10_000, waitMs: 7_000 };
  const ops = opsMadeElsewhere(
    { userId: fixture.userId, sessionId, agentId },
    limits,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([...BROWSER_TOOLS], ops as unknown as HubOps, limits);
  return {
    sessionId,
    call: async (tool, input = {}) => {
      const definition = set.tools[set.names.indexOf(tool)];
      if (definition === undefined) throw new Error(`no ${tool}`);
      const result = (await definition.handler(input, {})) as {
        content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
        isError?: boolean;
      };
      return {
        text: result.content.map(({ text }) => text ?? '').join('\n'),
        error: result.isError === true,
        images: result.content.flatMap((block) =>
          block.type === 'image'
            ? [{ mimeType: block.mimeType ?? '', data: block.data ?? '' }]
            : [],
        ),
      };
    },
  };
};

const proofCountOf = async (sessionId: string): Promise<number> => {
  const { sequelize } = await import('../database/models');
  const { QueryTypes } = await import('sequelize');
  const [row] = await sequelize.query<{ count: string }>(
    `SELECT count(*) AS count FROM "artifactProofs" WHERE "sessionId" = $1`,
    { bind: [sessionId], type: QueryTypes.SELECT },
  );
  return Number(row?.count ?? 0);
};

beforeAll(async () => {
  h = await startHarness();
  fixture = await startDriverFixture(h);
  await Promise.all([
    import('../database/models/Session'),
    import('../modules/claude/tools'),
    import('../modules/sessions/hubOpsElsewhere'),
    import('../modules/browserDriver/drives'),
  ]);
});

afterAll(async () => {
  await fixture.stop();
  await h.stop();
});

describe('the browser tools of an agent that holds them', () => {
  test.skipIf(!realBrowser)(
    'Medium: drive the app, return the screenshot and end with the artifact and the routes the browser visited',
    async () => {
      const agent = await callerOf([...BROWSER_TOOLS]);
      const started = await agent.call('mcp__hub__browser_start_drive', {
        prNumber: 7,
        headSha: HEAD_SHA,
      });
      expect(started).toMatchObject({ error: false });
      expect(started.text).toContain(`pull request 7 at ${HEAD_SHA}`);
      const navigated = await agent.call('mcp__hub__browser_navigate', {
        url: `${fixture.appOrigin}/`,
      });
      expect(navigated.text).toContain('Page /');
      const snapshot = await agent.call('mcp__hub__browser_snapshot');
      expect(snapshot.text).toContain('link "Open the about page"');
      const clicked = await agent.call('mcp__hub__browser_click', {
        role: 'link',
        name: 'Open the about page',
      });
      expect(clicked.text).toContain('Page /about');
      const typed = await agent.call('mcp__hub__browser_type', {
        role: 'textbox',
        name: 'Your name',
        text: 'Ada',
      });
      expect(typed.error).toBe(false);
      const shot = await agent.call('mcp__hub__browser_screenshot', { label: 'About page' });
      expect(shot.images).toHaveLength(1);
      expect(shot.images[0]?.mimeType).toBe('image/png');
      expect(
        Buffer.from(shot.images[0]?.data ?? '', 'base64')
          .subarray(1, 4)
          .toString(),
      ).toBe('PNG');

      const ended = await agent.call('mcp__hub__browser_end_drive');
      expect(ended.error).toBe(false);
      expect(ended.text).toContain('Routes visited: / -> /about.');
      expect(ended.text).toContain('Screenshots kept: 1.');
      const artifactId = /proof artifact ([0-9a-f-]{36})/.exec(ended.text)?.[1] ?? '';
      const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
      const [row] = await readDrivesOfSession(agent.sessionId);
      expect(row).toMatchObject({
        prNumber: 7,
        prHeadSha: HEAD_SHA,
        status: 'finished',
        artifactId,
      });
      expect(row?.routes.map((entry) => entry.route)).toEqual(['/', '/about']);
    },
  );

  test.skipIf(!realBrowser)(
    'Medium: a failed scripted run stops at its step and returns the step, reason, route, snapshot and a screenshot as a non-error result, because the CLI drops images from error results; it stores no proof, and a clean rerun does',
    async () => {
      const agent = await callerOf([...BROWSER_TOOLS]);
      const pullRequest = { prNumber: 8, headSha: HEAD_SHA };
      const go = (path: string) => ({ do: 'go', url: `${fixture.appOrigin}${path}` });
      const failed = await agent.call('mcp__hub__browser_run_script', {
        ...pullRequest,
        dwellMs: 0,
        steps: [
          go('/'),
          { do: 'click', target: { role: 'link', name: 'Open the about page' } },
          go('/twins'),
          { do: 'click', target: { role: 'button', name: 'Twin' } },
          go('/landed'),
        ],
      });
      expect(failed.error).toBe(false);
      expect(failed.text).toContain('Script failed at step 4');
      expect(failed.text).toContain('2 elements are the button named "Twin"');
      expect(failed.text).toContain('Routes visited: / -> /about -> /twins.');
      expect(failed.text).toContain('button "Twin"');
      expect(failed.images).toHaveLength(1);
      const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
      const [failedRow] = await readDrivesOfSession(agent.sessionId);
      expect(failedRow).toMatchObject({
        status: 'failed',
        endReason: 'scriptFailed',
        artifactId: null,
        prNumber: 8,
      });
      expect(await proofCountOf(agent.sessionId)).toBe(0);

      const clean = await agent.call('mcp__hub__browser_run_script', {
        ...pullRequest,
        dwellMs: 0,
        steps: [
          go('/'),
          { do: 'click', target: { role: 'link', name: 'Open the about page' } },
          { do: 'type', target: { label: 'Your name' }, text: 'Ada' },
          { do: 'expect', target: { text: 'About page' } },
        ],
      });
      expect(clean.error).toBe(false);
      expect(clean.text).toContain('Script ran: 4 steps');
      expect(clean.text).toContain('Routes visited: / -> /about.');
      const artifactId = /proof artifact ([0-9a-f-]{36})/.exec(clean.text)?.[1] ?? '';
      const rows = await readDrivesOfSession(agent.sessionId);
      expect(rows.map((row) => [row.status, row.artifactId])).toEqual([
        ['failed', null],
        ['finished', artifactId],
      ]);
      expect(await proofCountOf(agent.sessionId)).toBe(1);
    },
  );

  test.skipIf(!realBrowser)(
    'Medium: a page that never stops talking to the network settles at once instead of waiting for the network to idle',
    async () => {
      const agent = await callerOf([...BROWSER_TOOLS]);
      const startedAt = Date.now();
      const navigated = await agent.call('mcp__hub__browser_navigate', {
        url: `${fixture.appOrigin}/live`,
      });
      expect(navigated.text).toContain('Page /live');
      expect(Date.now() - startedAt).toBeLessThan(1800);
      await agent.call('mcp__hub__browser_end_drive');
    },
  );

  test('Medium: say that no drive is open when ending a drive that was never started, and open none', async () => {
    const agent = await callerOf([...BROWSER_TOOLS]);
    const ended = await agent.call('mcp__hub__browser_end_drive');
    expect(ended).toMatchObject({
      error: false,
      text: 'No browser drive is open for this session.',
    });
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    expect(await readDrivesOfSession(agent.sessionId)).toEqual([]);
  });
});

describe('the browser tools of an agent that lost them', () => {
  test('High: refuse every tool of an agent whose grant was unticked after its run was served, and open no drive', async () => {
    const agent = await callerOf([]);
    for (const tool of BROWSER_TOOLS) {
      const answer = await agent.call(tool, {
        url: `${fixture.appOrigin}/`,
        role: 'link',
        name: 'x',
        text: 'x',
      });
      expect(answer.error).toBe(true);
      expect(answer.text).toContain('is no longer available to your agent');
    }
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    expect(await readDrivesOfSession(agent.sessionId)).toEqual([]);
  });
});
