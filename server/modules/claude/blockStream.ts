import type { SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';
import type { Redactor, StreamRedactor } from '../secrets/redact';

// Where a turn's live events go before the session id is stamped on them (execute.ts).
type Emit = (event: SessionEventBody) => void;

// One thinking or answer block of a turn, in stream order. A turn holds several when the model
// thinks, answers, calls a tool and goes again; `block` on the live events is the index here.
// text is empty for a block that streamed no deltas. `drained` is set on an answer the CLI wrote
// after the turn's result, in a late turn of its own (execute.ts readStream): it was never streamed
// live, and is added at the end of the turn.
export interface TurnBlock {
  kind: 'thinking' | 'answer';
  text: string;
  drained?: true;
}

// Only thinking and text blocks carry text a UI shows; tool calls and redacted thinking do not.
const blockKind = (type: string): TurnBlock['kind'] | null => {
  if (type === 'thinking') return 'thinking';
  if (type === 'text') return 'answer';
  return null;
};

export interface BlockStream {
  // fills as the stream goes; a live event's `block` is an index into it
  blocks: Array<TurnBlock>;
  // takes a main-loop raw API stream event and ignores the ones that are not block events
  handle: (e: SDKPartialAssistantMessage['event']) => void;
  // ends the open block, sending what its redaction still held; for the end of the turn
  close: () => void;
  // every block of the turn so far that has sent text, oldest first, each with the text sent for
  // it: the closed ones whole, the open one up to now. The text is exactly the concatenation of the
  // deltas emitted for that block, so it carries nothing the live events did not. O(length of the
  // turn's text) time and memory: it copies every block.
  snapshot: () => Array<BlockSoFar>;
}

export interface BlockSoFar {
  kind: TurnBlock['kind'];
  // the `block` number the block's live events carry
  block: number;
  text: string;
  // the block is still being written, so more deltas follow
  open: boolean;
}

/*
 * Numbers the turn's thinking and answer blocks and emits each delta tagged with its block, so a
 * UI opens a new block when the number changes instead of guessing where one ends. Ids count up
 * across every API call of the turn, so two answers around a tool call stay two blocks.
 *
 * Each block's text goes through its own redaction stream (secrets/redact.ts): a delta's tail that
 * could be the start of a secret value is held back until the next delta shows whether it is one,
 * and sent when the block ends. The blocks a turn's result carries are the scrubbed text, so what
 * a run stores as its reply is too. With nothing to scrub, every delta goes out as it came, and no
 * event ever carries empty text.
 */
export const createBlockStream = (emit: Emit, redactor: Redactor): BlockStream => {
  const blocks: Array<TurnBlock> = [];
  // the block being streamed; null between blocks and inside a tool call
  let open: { id: number; block: TurnBlock; scrub: StreamRedactor } | null = null;
  // an empty text is never an event: a delta the redaction held back whole, a block's end with
  // nothing held, a thinking block that carried only its signature
  const send = (at: { id: number; block: TurnBlock }, text: string): void => {
    if (text === '') return;
    at.block.text += text;
    emit({ type: at.block.kind === 'thinking' ? 'thinking' : 'answer', block: at.id, text });
  };
  const close = (): void => {
    if (open === null) return;
    send(open, open.scrub.flush());
    open = null;
  };
  const handle: BlockStream['handle'] = (e) => {
    if (e.type === 'content_block_start') {
      close();
      const kind = blockKind(e.content_block.type);
      if (kind !== null) {
        const block: TurnBlock = { kind, text: '' };
        blocks.push(block);
        open = { id: blocks.length - 1, block, scrub: redactor.stream() };
      }
    } else if (e.type === 'content_block_stop') {
      close();
    } else if (e.type === 'content_block_delta' && open !== null) {
      // the delta type is the separator: thinking_delta vs text_delta
      if (e.delta.type === 'thinking_delta') {
        send(open, open.scrub.push(e.delta.thinking));
      } else if (e.delta.type === 'text_delta') {
        send(open, open.scrub.push(e.delta.text));
      }
    }
  };
  const snapshot: BlockStream['snapshot'] = () =>
    blocks.flatMap((block, id) =>
      block.text === ''
        ? []
        : [{ kind: block.kind, block: id, text: block.text, open: open?.block === block }],
    );
  return { blocks, handle, close, snapshot };
};
