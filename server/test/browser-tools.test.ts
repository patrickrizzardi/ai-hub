import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { HubOps } from '../modules/claude/tools/contract';
import { HEAD_SHA, realBrowser, startDriverFixture } from './browserDriverFixture';
import type { DriverFixture } from './browserDriverFixture';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The seven browser tools (claude/tools/browser.ts, sessions/hubBrowser.ts) called through the
 * handlers a run is served, bound to a real session and agent in a real database, over the same
 * fixture as browser-driver.test.ts (real Chromium, the hub's proxy, a small app on 127.0.0.1).
 * Medium tier: the calling surface of a flow whose record is what a verdict reads; the drive's own
 * behaviour is in browser-driver.test.ts.
 */

const BROWSER_TOOLS = [
  'mcp__hub__browser_start_drive',
  'mcp__hub__browser_navigate',
  'mcp__hub__browser_snapshot',
  'mcp__hub__browser_click',
  'mcp__hub__browser_type',
  'mcp__hub__browser_screenshot',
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
  // Exit line 1 to 3 through the tools: the agent drives, the hub records and logs.
  // Bug caught: a tool that answers without the browser's real result (a made-up route, no image),
  // or an end that gives no artifact id, or a drive log without the routes the browser visited.
  test.skipIf(!realBrowser)(
    'drive the app, return the screenshot and end with the artifact',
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

  // Bug caught: an end with no drive answering with an error, or opening a drive to end it.
  test('say that no drive is open when ending a drive that was never started', async () => {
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
  // Bug caught: a tool a run was served before the owner unticked it still driving a browser.
  test('refuse every tool and open no drive', async () => {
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
