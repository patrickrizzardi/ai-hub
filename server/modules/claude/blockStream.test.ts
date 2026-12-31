import { expect, test } from 'bun:test';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';
import { NO_REDACTION } from '../secrets/redact';
import { createBlockStream } from './blockStream';
import type { BlockStream } from './blockStream';

/*
 * The live thinking and answer events a turn's raw stream becomes (blockStream.ts). Medium tier
 * (the stream-to-socket contract): an empty event opens an empty block in the live view. A held
 * tail sent when a failing turn closes the stream is execute.ts's, in turn-notices.test.ts.
 */

type Event = Parameters<BlockStream['handle']>[0];

const start = (type: string): Event =>
  ({ type: 'content_block_start', index: 0, content_block: { type } }) as unknown as Event;
const delta = (body: Record<string, unknown>): Event =>
  ({ type: 'content_block_delta', index: 0, delta: body }) as unknown as Event;
const stop = { type: 'content_block_stop', index: 0 } as unknown as Event;

const sent = (stream: Array<Event>): Array<SessionEventBody> => {
  const events: Array<SessionEventBody> = [];
  const blocks = createBlockStream((event) => events.push(event), NO_REDACTION);
  for (const e of stream) blocks.handle(e);
  blocks.close();
  return events;
};

test.each([
  [
    'a signature-only thinking block',
    [start('thinking'), delta({ type: 'signature_delta', signature: 'sig' }), stop],
  ],
  ['a text block with no deltas', [start('text'), stop]],
])(
  "Medium: %s sends nothing (bug: a block's end with nothing held, or a thinking block that carried only its signature, sent as an empty event when the user has nothing to scrub)",
  (_case, stream) => {
    expect(sent(stream)).toEqual([]);
  },
);
