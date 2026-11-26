/*
 * A turn that is running is read from two places that overlap: the transcript the server stores as
 * the turn runs (each thinking or text block, once it is complete) and the live stream the page
 * folded since it subscribed. A page opened or reconnected mid-turn reads the transcript while its
 * live copy already holds blocks that finished a moment before the read, so both hold them. A
 * block has no id the two share (the CLI's entries carry no block number), so the page lines them
 * up by what they say, at the seam where one source takes over from the other.
 */

/** One thinking or answer block, as either source holds it. */
export interface Block {
  readonly kind: 'thinking' | 'say';
  readonly text: string;
}

/**
 * How many blocks at the head of `live` (oldest first) the transcript already holds as its last
 * blocks. The live copy begins at the subscription, so what it shares with the transcript is its
 * first blocks against the transcript's last ones, in order and with nothing between. The first
 * live block may have been joined mid-way, so it only has to be the end of its stored block; the
 * rest must say the same thing. Zero when the live copy begins after everything stored.
 *
 * O(min(S, L)^2) time worst case, O(1) extra memory; a mismatch ends a comparison at the first
 * block that differs, so it is O(min(S, L)) in practice.
 */
export const storedCopyCount = (
  storedTail: ReadonlyArray<Block>,
  live: ReadonlyArray<Block>,
): number => {
  for (let length = Math.min(storedTail.length, live.length); length > 0; length -= 1) {
    const first = storedTail.length - length;
    const copies = live.slice(0, length).every((block, offset) => {
      const stored = storedTail[first + offset];
      if (stored === undefined || stored.kind !== block.kind) {
        return false;
      }
      const stream = block.text.trim();
      const kept = stored.text.trim();
      return stream !== '' && (offset === 0 ? kept.endsWith(stream) : kept === stream);
    });
    if (copies) {
      return length;
    }
  }
  return 0;
};
