import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import type { TaskView } from '../../../../shared/validation/Board';
import { moveTaskTool } from './boardMoves';
import type { HubOps, ToolText } from './contract';

const blockedCard = (blockedBy: TaskView['blockedBy']): TaskView =>
  ({
    id: 7,
    title: 'A card',
    status: 'blocked',
    blockedBy,
    blockedReason: 'needs a call',
    version: 2,
  }) as unknown as TaskView;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const moveRecorder = () => {
  const requests: Array<{ blockedBy?: string }> = [];
  const ops = {
    taskMove: async (request: { blockedBy?: string }) => {
      requests.push(request);
      return blockedCard(request.blockedBy === 'owner' ? 'owner' : 'lead');
    },
    taskEscalate: async () => ({ task: blockedCard('owner'), to: 'owner' as const }),
  } as unknown as HubOps;
  return { requests, tool: moveTaskTool(ops) };
};

const callMove = async (
  tool: ReturnType<typeof moveTaskTool>,
  input: Record<string, unknown>,
): Promise<ToolText> =>
  (await tool.handler(
    input as never,
    { signal: new AbortController().signal } as never,
  )) as ToolText;

describe('move_task blockedBy', () => {
  test("High: move_task takes lead and owner, and refuses the old name patrick (bug: the old stored name 'patrick' still accepted from an agent, so the tool text and the input contract disagree about what an agent may send)", () => {
    const schema = z.object(moveRecorder().tool.inputSchema as z.ZodRawShape);
    const base = { id: 7, to: 'blocked', reason: 'needs a call' };
    expect(schema.safeParse({ ...base, blockedBy: 'lead' }).success).toBe(true);
    expect(schema.safeParse({ ...base, blockedBy: 'owner' }).success).toBe(true);
    expect(schema.safeParse({ ...base }).success).toBe(true);
    expect(schema.safeParse({ ...base, blockedBy: 'patrick' }).success).toBe(false);
  });

  test.each(['owner', 'lead'] as const)(
    'High: move_task blockedBy %s reaches the board (bug: the handler dropping the blocker the agent named, or adding one it did not ask for, so the board stores or defaults the wrong one)',
    async (sent) => {
      const { requests, tool } = moveRecorder();
      await callMove(tool, { id: 7, to: 'blocked', reason: 'needs a call', blockedBy: sent });
      expect(requests[0]?.blockedBy).toBe(sent);
    },
  );

  test('High: move_task with no blockedBy sends none, so the board defaults it', async () => {
    const { requests, tool } = moveRecorder();
    await callMove(tool, { id: 7, to: 'blocked', reason: 'needs a call' });
    expect('blockedBy' in (requests[0] ?? {})).toBe(false);
  });

  test("High: the answers name the owner, never patrick (bug: the answer to a move or an escalation naming the stored 'patrick', so the agent reads a blocker the tool never offered it)", async () => {
    const { tool } = moveRecorder();
    const moved = textOf(
      await callMove(tool, { id: 7, to: 'blocked', reason: 'needs a call', blockedBy: 'owner' }),
    );
    const escalated = textOf(
      await callMove(tool, { id: 7, to: 'blocked', reason: 'needs a call', escalate: true }),
    );
    expect(escalated).toContain('waits on the owner');
    for (const text of [moved, escalated]) expect(text.toLowerCase()).not.toContain('patrick');
  });
});
