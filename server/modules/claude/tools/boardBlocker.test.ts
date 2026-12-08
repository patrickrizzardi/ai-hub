import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import type { TaskView } from '../../../../shared/validation/Board';
import { moveTaskTool } from './boardMoves';
import { blockerName, storedBlockedBy, toolBlockedBy } from './boardText';
import type { HubOps, ToolText } from './contract';

/*
 * The owner alias on move_task's blockedBy (High tier: a mapping across the tool boundary). The
 * tools say "owner"; the store, the REST routes and the client keep 'patrick'. No database: the
 * handler runs against an ops stub that records what the board would be asked to store.
 */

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
      return blockedCard(request.blockedBy === 'patrick' ? 'patrick' : 'lead');
    },
    taskEscalate: async () => ({ task: blockedCard('patrick'), to: 'patrick' as const }),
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

describe('the blockedBy owner alias maps both ways', () => {
  // Bug caught: the tool value reaching the store as 'owner' (the card then waits on nobody the
  // board recognises), or a stored 'patrick' printed as it is stored.
  test('tool owner is stored as patrick, tool lead stays lead', () => {
    expect(storedBlockedBy('owner')).toBe('patrick');
    expect(storedBlockedBy('lead')).toBe('lead');
  });

  test('stored patrick is named owner, stored lead and no blocker are named lead', () => {
    expect(blockerName('patrick')).toBe('owner');
    expect(blockerName('lead')).toBe('lead');
    expect(blockerName(null)).toBe('lead');
  });

  test('every tool value survives the round trip', () => {
    for (const value of toolBlockedBy) expect(blockerName(storedBlockedBy(value))).toBe(value);
  });

  // Bug caught: the stored name 'patrick' still accepted from an agent, so the tool text and the
  // input contract disagree about what an agent may send.
  test('move_task takes lead and owner, and refuses the stored name patrick', () => {
    const schema = z.object(moveRecorder().tool.inputSchema as z.ZodRawShape);
    const base = { id: 7, to: 'blocked', reason: 'needs a call' };
    expect(schema.safeParse({ ...base, blockedBy: 'lead' }).success).toBe(true);
    expect(schema.safeParse({ ...base, blockedBy: 'owner' }).success).toBe(true);
    expect(schema.safeParse({ ...base }).success).toBe(true);
    expect(schema.safeParse({ ...base, blockedBy: 'patrick' }).success).toBe(false);
  });

  // Bug caught: the handler passing the tool value through unmapped, or adding a blocker the agent
  // did not ask for, so the board stores or defaults the wrong one.
  test.each([
    ['owner', 'patrick'],
    ['lead', 'lead'],
  ] as const)('move_task blockedBy %s reaches the board as %s', async (sent, stored) => {
    const { requests, tool } = moveRecorder();
    await callMove(tool, { id: 7, to: 'blocked', reason: 'needs a call', blockedBy: sent });
    expect(requests[0]?.blockedBy).toBe(stored);
  });

  test('move_task with no blockedBy sends none, so the board defaults it', async () => {
    const { requests, tool } = moveRecorder();
    await callMove(tool, { id: 7, to: 'blocked', reason: 'needs a call' });
    expect('blockedBy' in (requests[0] ?? {})).toBe(false);
  });

  // Bug caught: the answer to a move or an escalation naming the stored 'patrick', so the agent
  // reads a blocker the tool never offered it.
  test('the answers name the owner, never patrick', async () => {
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
