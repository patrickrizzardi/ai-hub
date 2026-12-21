import type { UUID } from 'node:crypto';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { FileKind } from '../../../shared/validation/SessionFile';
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
 *
 * A message's files (files/send.ts) go after its images and before its text: a PDF as the API's
 * base64 `document` block with its name as the title, every other file as a text block
 * `<attachment name="…" kind="…">` around the text the hub made of it (files/sniff.ts), with any
 * `</attachment` in that text written `&lt;/attachment` so the file cannot close its block. The CLI
 * does not touch these blocks, unlike images (measured against a fake API: a document block, a
 * text-source document and a text block reached the request byte for byte). Every later request of
 * the session carries them again, as the session's history, so a PDF costs its tokens each turn.
 *
 * After the files and before the text, a message with any attachment carries one more text block,
 * `<attachments>` with a line per attachment (`image id="…"`, `file id="…" name="…" kind="…"`):
 * the hub ids the agent passes an attachment on by (dispatch_agent's attachmentIds). The model
 * would otherwise never see an id, as the blocks above carry none.
 */

// An image a message carries: its bytes as base64 and their type, and the hub's id for it, with
// the ids its message has been claimed and linked under, oldest first (images/send.ts linkAttachments).
export interface PromptImage {
  imageId: string;
  mime: ImageMime;
  data: string;
  links: Array<string>;
}

// A file a message carries: its hub id and the ids its message has been claimed and linked under
// (files/send.ts), its name and kind, and its content as the model gets it: a PDF's bytes as base64,
// any other kind's text.
export interface PromptFile {
  fileId: string;
  name: string;
  kind: FileKind;
  data: string;
  links: Array<string>;
}

// The images and files a message carries, in the order they were attached.
export interface Attached {
  images: Array<PromptImage>;
  files: Array<PromptFile>;
}

// Whether there is anything attached.
export const isAttached = ({ images, files }: Attached): boolean =>
  images.length + files.length > 0;

// A message with attachments: its text, maybe empty, its images in the order they were attached, and
// its files likewise (absent for none).
export interface ImageMessage {
  text: string;
  images: Array<PromptImage>;
  files?: Array<PromptFile>;
}

// One message as a turn takes it.
export type Message = string | ImageMessage;

// What a push takes: one text, or several messages as the blocks of one user message. A message
// with images alone goes as a list of one.
export type TurnPrompt = string | Array<Message>;

// A message's text, as the model gets it (typedText).
export const textOf = (message: Message): string =>
  typedText(typeof message === 'string' ? message : message.text);

// A message as a push takes it.
export const promptOf = (message: Message): TurnPrompt =>
  typeof message === 'string' ? message : [message];

// The images a prompt carries, in order.
export const imagesOf = (prompt: TurnPrompt): Array<PromptImage> =>
  typeof prompt === 'string'
    ? []
    : prompt.flatMap((message) => (typeof message === 'string' ? [] : message.images));

// The files a prompt carries, in order.
export const filesOf = (prompt: TurnPrompt): Array<PromptFile> =>
  typeof prompt === 'string'
    ? []
    : prompt.flatMap((message) => (typeof message === 'string' ? [] : (message.files ?? [])));

export interface TurnInput {
  iterable: AsyncIterable<SDKUserMessage>;
  push: (content: TurnPrompt, priority?: 'next', uuid?: UUID) => string;
  close: () => void;
}

type Blocks = Exclude<SDKUserMessage['message']['content'], string>;

const attributeOf = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

const ATTACHMENT_OPEN = '<attachment name="';
const ATTACHMENT_CLOSE = '\n</attachment>';

// A file's text with every closing tag of its block made harmless, so the file cannot end its block
// early and have its own words read as the owner's message after it. Only that tag is touched: code
// and markup keep their `<`. O(n) time and memory in the text's length.
const contentOf = (text: string): string => text.replaceAll(/<\/(attachment)/gi, '&lt;/$1');

const IDS_OPEN = '<attachments>\n';
const IDS_CLOSE = '\n</attachments>';

// Whether a stored text block is a file's text as fileBlocks wrote it, or the ids block idBlock
// wrote, not words someone typed: the transcript leaves both out of a message's text (the file
// rides on the message in `files`).
export const isAttachmentBlock = (text: string): boolean =>
  (text.startsWith(ATTACHMENT_OPEN) && text.endsWith(ATTACHMENT_CLOSE)) ||
  (text.startsWith(IDS_OPEN) && text.endsWith(IDS_CLOSE));

/*
 * A message's own text as it goes to the model and as the hub keeps it: unchanged, unless it reads
 * as an attachment block, when its closing tags are escaped as a file's are (contentOf). The
 * transcript hides a block of that shape, so without this an agent (or text a hostile file talked it
 * into) could send another agent words the owner never sees in that agent's chat. O(n) in its length.
 */
const typedText = (text: string): string => (isAttachmentBlock(text) ? contentOf(text) : text);

const fileBlocks = (files: ReadonlyArray<PromptFile>): Blocks => [
  ...files
    .filter(({ kind }) => kind === 'pdf')
    .map(({ name, data }) => ({
      type: 'document' as const,
      source: { type: 'base64' as const, media_type: 'application/pdf' as const, data },
      title: name,
    })),
  ...files
    .filter(({ kind }) => kind !== 'pdf')
    .map(({ name, kind, data }) => ({
      type: 'text' as const,
      text: `${ATTACHMENT_OPEN}${attributeOf(name)}" kind="${kind}">\n${contentOf(data)}${ATTACHMENT_CLOSE}`,
    })),
];

// A name as one line of an attribute: whitespace runs collapsed, `&`, `"` and `<` escaped, so a
// name cannot close the block or start a line of its own.
const lineAttributeOf = (value: string): string => attributeOf(value.replaceAll(/\s+/g, ' '));

/*
 * The ids block of a message with attachments: one line per attachment, in the order the model
 * gets them (images, PDFs, then other files), with the hub id each has in this session, so the agent
 * can pass one on by id (a tool that takes attachment ids). Built from the ids and names only: no
 * file content goes in, and a name is escaped as in fileBlocks. O(n) in the attachments.
 */
const idBlock = (images: ReadonlyArray<PromptImage>, files: ReadonlyArray<PromptFile>): Blocks => {
  if (images.length + files.length === 0) return [];
  const fileLine = ({ fileId, name, kind }: PromptFile): string =>
    `file id="${fileId}" name="${lineAttributeOf(name)}" kind="${kind}"`;
  const lines = [
    ...images.map(({ imageId }) => `image id="${imageId}"`),
    ...files.filter(({ kind }) => kind === 'pdf').map(fileLine),
    ...files.filter(({ kind }) => kind !== 'pdf').map(fileLine),
  ];
  return [{ type: 'text', text: `${IDS_OPEN}${lines.join('\n')}${IDS_CLOSE}` }];
};

const blocksOf = (message: Message): Blocks => {
  if (typeof message === 'string') return [{ type: 'text', text: typedText(message) }];
  return [
    ...message.images.map(({ mime, data }) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: mime, data },
    })),
    ...fileBlocks(message.files ?? []),
    ...idBlock(message.images, message.files ?? []),
    ...(message.text === '' ? [] : [{ type: 'text' as const, text: typedText(message.text) }]),
  ];
};

const messageContent = (content: TurnPrompt): SDKUserMessage['message']['content'] =>
  typeof content === 'string' ? typedText(content) : content.flatMap(blocksOf);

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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const uuidOf = (id: string): UUID => {
  if (!UUID_PATTERN.test(id)) {
    throw new Error(`A leftover message was sent with an id that is not a uuid: ${id}`);
  }
  return id as UUID;
};
