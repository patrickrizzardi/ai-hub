import { expect, test } from 'bun:test';
import { readCapped } from '../git/git';
import { listening } from './sshProcess';

// A stream that yields the given reads in order.
const streamOf = (reads: ReadonlyArray<Uint8Array>): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start: (controller) => {
      for (const read of reads) controller.enqueue(read);
      controller.close();
    },
  });

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

// What the listener heard from reading the reads with the cap, and what the read kept.
const heard = async (
  reads: ReadonlyArray<Uint8Array>,
  cap: number,
): Promise<{ pieces: Array<string>; kept: string; overflowed: boolean }> => {
  const pieces: Array<string> = [];
  const { onChunk } = listening('stdout', (_stream, text) => pieces.push(text));
  const done = await readCapped(streamOf(reads), cap, {
    stop: () => undefined,
    settled: new Promise<void>(() => undefined),
    ...(onChunk === undefined ? {} : { onChunk }),
  });
  return { pieces, kept: done.bytes.toString('utf8'), overflowed: done.overflowed };
};

// High tier (untrusted input, a cap). Bugs caught: live output that goes on past the 64 KiB cap
// the stored output stops at (the owner would see text the log never holds), a piece cut at the
// cap that is not the same bytes the read kept, and a character split across two reads shown as
// two replacement characters.
test('live pieces are exactly what the read kept: in order, stopping at the cap, characters whole', async () => {
  const euro = encode('€');
  const split = await heard([encode('a'), euro.subarray(0, 1), euro.subarray(1), encode('b')], 100);
  expect(split.pieces.join('')).toBe('a€b');
  expect(split.pieces.join('')).toBe(split.kept);

  const capped = await heard([encode('abcd'), encode('efgh'), encode('ijkl')], 6);
  expect(capped.overflowed).toBe(true);
  expect(capped.pieces).toEqual(['abcd', 'ef']);
  expect(capped.kept).toBe('abcdef');

  const exact = await heard([encode('abcd'), encode('ef')], 6);
  expect(exact.overflowed).toBe(false);
  expect(exact.pieces.join('')).toBe('abcdef');
});
