import type { UUID } from 'node:crypto';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

/*
 * The prompt channel of one turn. The SDK only honours interrupt() and the other control requests
 * when its prompt is an AsyncIterable, so a turn's prompt is always fed through this queue instead
 * of being passed as a string.
 *
 * push enqueues a user message and returns the uuid it was stamped with (the caller's, when it
 * gives one, else a new one); the SDK echoes that uuid
 * in its command_lifecycle messages, which is how the caller learns the message was delivered.
 * priority 'next' folds the message into the running turn at the next tool boundary. close ends
 * the iterable once the queue is empty, and a push after close is dropped.
 *
 * A message is one text, or several sent as the text blocks of one user message, in order (the
 * turn an interrupt starts, sessions/dispatch.ts).
 */
export interface TurnInput {
  iterable: AsyncIterable<SDKUserMessage>;
  push: (content: string | Array<string>, priority?: 'next', uuid?: UUID) => string;
  close: () => void;
}

const messageContent = (content: string | Array<string>): SDKUserMessage['message']['content'] =>
  typeof content === 'string' ? content : content.map((text) => ({ type: 'text', text }));

export const createTurnInput = (): TurnInput => {
  const queue: Array<SDKUserMessage> = [];
  let closed = false;
  // resolves the generator's current wait; null while it is not waiting
  let wake: (() => void) | null = null;

  const notify = (): void => {
    wake?.();
    wake = null;
  };

  const waitForPush = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  };

  const generate = async function* (): AsyncGenerator<SDKUserMessage, void> {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
      } else if (closed) {
        return;
      } else {
        await waitForPush();
      }
    }
  };

  const push = (
    content: string | Array<string>,
    priority?: 'next',
    uuid: UUID = crypto.randomUUID(),
  ): string => {
    if (!closed) {
      queue.push({
        type: 'user',
        message: { role: 'user', content: messageContent(content) },
        parent_tool_use_id: null,
        uuid,
        ...(priority === undefined ? {} : { priority }),
      });
      notify();
    }
    return uuid;
  };

  const close = (): void => {
    closed = true;
    notify();
  };

  return { iterable: generate(), push, close };
};
