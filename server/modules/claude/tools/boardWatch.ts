import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * watch and unwatch: a session's watches on task board cards and plans (board/watches.ts), which
 * the hub wakes it by (sessions/boardWake.ts). Granted by attaching each to the agent
 * (shared/validation/Claude.ts attachedHubTools).
 */

export const WATCH_DESCRIPTION =
  'Watch a task board card, or a plan and so every card in it you can see: the hub wakes you with a message each time one changes status, unless you made the change, and for a plan also when the owner moves the plan itself to done or cancelled. Sending work with dispatch_agent to a session that holds a card, or a session you dispatched accepting one, already watches it for you (the card, or its plan when your agent watches plans by default). Refused for a card you cannot see.';

export const UNWATCH_DESCRIPTION =
  'Stop watching a task board card or a plan, which ends its messages to you. A watch on its plan still wakes you for the card.';

const watchInput = {
  kind: z.enum(['task', 'plan']).describe('task for one card, plan for every card in a plan'),
  id: z.number().int().positive().describe('The card number, or the plan id'),
};

const named = ({ kind, id }: { kind: 'task' | 'plan'; id: number }): string =>
  kind === 'task' ? `card #${id}` : `plan ${id}`;

export const watchTool = (ops: HubOps): ReturnType<typeof tool<typeof watchInput>> =>
  tool('watch', WATCH_DESCRIPTION, watchInput, async (target) => {
    try {
      const added = await ops.taskWatch(target);
      return toolText(added ? `Watching ${named(target)}.` : `Already watching ${named(target)}.`);
    } catch (error) {
      return failure('Watch refused', error);
    }
  });

export const unwatchTool = (ops: HubOps): ReturnType<typeof tool<typeof watchInput>> =>
  tool('unwatch', UNWATCH_DESCRIPTION, watchInput, async (target) => {
    try {
      const removed = await ops.taskUnwatch(target);
      return toolText(
        removed ? `Stopped watching ${named(target)}.` : `You were not watching ${named(target)}.`,
      );
    } catch (error) {
      return failure('Unwatch refused', error);
    }
  });
