import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;
let openGate: () => void = () => undefined;
const gate = new Promise<void>((resolve) => {
  openGate = resolve;
});

beforeAll(async () => {
  h = await startHarness({
    tokenCounts: {
      prompt: async (text) => {
        await gate;
        return text.length;
      },
      hubTools: async () => {
        await gate;
        return 1;
      },
    },
  });
});

afterAll(async () => {
  await h.stop();
});

interface Listed {
  id: number;
  promptTokens: number;
  promptComplete: boolean;
}

// Medium tier. Bug caught: the first GET /agents after a restart waited for every token measurement
// (about 20 s live) before answering at all.
test('the first list answers with pending totals while measuring, and a push brings the measured ones', async () => {
  const userId = await h.newUser();
  await h.newAccount(userId);
  const { default: Agent } = await import('../database/models/Agent');
  const agentId = await h.newAgent(userId, { name: 'Cold', tools: ['Read'] });
  await Agent.update({ definitionTokens: 50, toolsTokens: 60 }, { where: { id: agentId } });
  const client = h.connect(userId);
  await client.opened;

  const startedAt = performance.now();
  const response = await h.api(userId, 'GET', '/api/v1/agents');
  const answeredInMs = performance.now() - startedAt;

  const pending = (response.json as Array<Listed>).find((row) => row.id === agentId);
  expect(pending?.promptComplete).toBe(false);
  expect(answeredInMs).toBeLessThan(2_000);

  openGate();
  const pushed = await client.next(
    (message) =>
      message.type === 'rowUpdated' && message.kind === 'agent' && message.row.id === agentId,
  );
  expect(pushed.row.promptComplete).toBe(true);
  expect(pushed.row.promptTokens).toBeGreaterThan(pending?.promptTokens ?? 0);
  await client.close();
});
