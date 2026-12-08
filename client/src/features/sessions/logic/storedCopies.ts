/*
 * A turn that is running is read from two places that overlap: the transcript the server stores as
 * the turn runs (each thinking or text block, once it is complete) and the live stream the page
 * folded since it subscribed. A page opened or reconnected mid-turn reads the transcript while its
 * live copy already holds blocks that finished a moment before the read, so both hold them. A
 * block has no id the two share (the CLI's entries carry no block number), so the page lines them
 * up by what they say, at the seam where one source takes over from the other. A message does have
 * one (its uuid, which stored and live both carry): transcript.ts matches messages by it and then
 * uses these helpers only on the blocks inside the turn that message opened.
 */

/** One thinking or answer block, as either source holds it. */
export interface Block {
  readonly kind: 'thinking' | 'say';
  readonly text: string;
}

/**
 * How many blocks at the head of `live` (oldest first) the transcript already holds. Two ways the
 * two sources line up, the longer match winning:
 *  - at the seam: the live copy begins at the subscription, so what it shares with the transcript
 *    is its first blocks against the transcript's last ones, in order and with nothing between;
 *  - from the turn's start: a page that joined mid-turn is sent every block of the turn so far
 *    (blockSnapshot), so its live copy is the whole turn and its first blocks are the first blocks
 *    of `storedTail`, which holds the same turn; the transcript is ahead of or behind the live
 *    copy by whole blocks, or by the end of the open block, so all of the shorter side must match.
 * The first live block may have been joined mid-way, so at the seam it only has to be the end of its
 * stored block; the rest must say the same thing, except the last live block, which may be the
 * start of its stored block when the stored read got ahead of the live stream. Zero when the live
 * copy begins after everything stored.
 *
 * O(min(S, L)^2) time worst case, O(1) extra memory; a mismatch ends a comparison at the first
 * block that differs, so it is O(min(S, L)) in practice.
 */
export const storedCopyCount = (
  storedTail: ReadonlyArray<Block>,
  live: ReadonlyArray<Block>,
): number => {
  const longest = Math.min(storedTail.length, live.length);
  for (let length = longest; length > 0; length -= 1) {
    // from the turn's start, only the whole of the shorter side counts: a copy that stops short
    // of it is a coincidence of words, not one source holding the other
    const fromStart = length === longest && copiesAt(storedTail, 0, live, length);
    if (fromStart || copiesAt(storedTail, storedTail.length - length, live, length)) {
      return length;
    }
  }
  return 0;
};

/**
 * How many blocks at the head of `live` a stored turn already holds, when both are known to begin
 * at the same message (a live message and its stored copy share an id), so the live blocks line up
 * with the stored ones from the start. All of the shorter side must match, as in the from-start
 * case of `storedCopyCount`; zero when it does not, which shows the live blocks as they are. There
 * is no seam match: the turn's start is known, so a repeat of the stored tail is no copy.
 *
 * O(min(S, L)) time, O(1) extra memory.
 */
export const storedCopyCountFromStart = (
  storedTurn: ReadonlyArray<Block>,
  live: ReadonlyArray<Block>,
): number => {
  const length = Math.min(storedTurn.length, live.length);
  return length > 0 && copiesAt(storedTurn, 0, live, length) ? length : 0;
};

/** Whether the first `length` live blocks are the stored blocks from `first` on. */
const copiesAt = (
  storedTail: ReadonlyArray<Block>,
  first: number,
  live: ReadonlyArray<Block>,
  length: number,
): boolean =>
  live.slice(0, length).every((block, offset) => {
    const stored = storedTail[first + offset];
    if (stored === undefined || stored.kind !== block.kind) {
      return false;
    }
    const stream = block.text.trim();
    const kept = stored.text.trim();
    if (stream === '') {
      return false;
    }
    if (kept === stream) {
      return true;
    }
    return (
      (offset === 0 && kept.endsWith(stream)) || (offset === length - 1 && kept.startsWith(stream))
    );
  });
