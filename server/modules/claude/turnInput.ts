import type { UUID } from 'node:crypto';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ImageMime } from '../../../shared/validation/SessionImage';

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
 * A pushed prompt is one message, or several sent as the blocks of one user message, in order (the
 * turn an interrupt starts, sessions/dispatch.ts). A message is its text, or its text with the
 * images it carries (sessions/dispatch.ts, images/send.ts): each image goes as the API's base64
 * image block, in the order attached, ahead of the message's text, and a message of images alone
 * has no text block (the API refuses an empty one). The image's hub id stays here: the CLI gets the
 * block alone. The CLI shrinks and re-encodes an image the model gets itself (its long side to about
 * 2000 px, anything over about 500 KB to a JPEG), so the original goes as it was uploaded.
 */

// An image a message carries: its bytes as base64 and their type, and the hub's id for it, with
// the ids its message has been claimed and linked under, oldest first (images/send.ts linkImages).
export interface PromptImage {
  imageId: string;
  mime: ImageMime;
  data: string;
  links: Array<string>;
}

// A message with images: its text, maybe empty, and its images in the order they were attached.
export interface ImageMessage {
  text: string;
  images: Array<PromptImage>;
}

// One message as a turn takes it.
export type Message = string | ImageMessage;

// What a push takes: one text, or several messages as the blocks of one user message. A message
// with images alone goes as a list of one.
export type TurnPrompt = string | Array<Message>;

export const textOf = (message: Message): string =>
  typeof message === 'string' ? message : message.text;

// A message as a push takes it.
export const promptOf = (message: Message): TurnPrompt =>
  typeof message === 'string' ? message : [message];

// The images a prompt carries, in order.
export const imagesOf = (prompt: TurnPrompt): Array<PromptImage> =>
  typeof prompt === 'string'
    ? []
    : prompt.flatMap((message) => (typeof message === 'string' ? [] : message.images));

export interface TurnInput {
  iterable: AsyncIterable<SDKUserMessage>;
  push: (content: TurnPrompt, priority?: 'next', uuid?: UUID) => string;
  close: () => void;
}

type Blocks = Exclude<SDKUserMessage['message']['content'], string>;

const blocksOf = (message: Message): Blocks => {
  if (typeof message === 'string') return [{ type: 'text', text: message }];
  return [
    ...message.images.map(({ mime, data }) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: mime, data },
    })),
    ...(message.text === '' ? [] : [{ type: 'text' as const, text: message.text }]),
  ];
};

const messageContent = (content: TurnPrompt): SDKUserMessage['message']['content'] =>
  typeof content === 'string' ? content : content.flatMap(blocksOf);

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
    content: TurnPrompt,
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
