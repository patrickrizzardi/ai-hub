// What one stored value is scrubbed as: the name it is shown as, and the value itself.
export interface RedactionEntry {
  label: string;
  value: string;
}

/*
 * Scrubbing a user's secret values out of what the hub stores and shows: each secret value the
 * secrets store holds for the user (every Claude token, the GitHub token, every project variable
 * that is not marked plain) is replaced, wherever it appears in a text, by `[secret: <name>]`: a
 * project secret's variable name, else the secret's own name. The value itself is never written in
 * its place. A plain project variable (store.ts redactionEntries leaves it out) is configuration,
 * such as a database name that is also part of the project's GitHub address, and passes as written.
 *
 * Where it runs, the points every path crosses (claude/execute.ts for a turn's own):
 *  - a turn's transcript, both ways: every entry the CLI mirrors into sessionMessages, and every
 *    entry loaded back on a resume (execute.ts redactingStore). Tool results, tool inputs, thinking
 *    and the user's own messages are all entries;
 *  - a turn's events before they leave for the socket (execute.ts createSafeEmit), the answer and
 *    thinking deltas through a stream that holds back a chunk's tail while it could still be the
 *    start of a value (stream below), so a value split across deltas is caught too; the turn's
 *    blocks, and so the run's stored reply (sessions/runLog.ts), are built from the scrubbed text;
 *  - the words a delivered message is shown with (sessions/noting.ts), the transcript a client
 *    reloads (sessions/transcript.ts, which also catches rows stored before a value was saved),
 *    a new session's title (sessions/dispatch.ts), and the agent process's stderr in the log
 *    (claude/confine.ts).
 *
 * A text that is cut short for showing is scrubbed before the cut, never after, since a value the
 * cut splits no longer matches and its visible part would go out: a tool call's label and output,
 * live and on reload (claude/toolEvents.ts, sessions/transcript.ts, through `cut`), the preview of
 * a tool input being typed (`settled`, then its end), and the stderr tail (a stream, then its end).
 *
 * Matching is exact, on the value with its leading and trailing whitespace trimmed (a key file's
 * last line break is often lost on the way), and a multi-line value is matched with \n and with
 * \r\n line ends, and each of its lines long enough to scrub (secretLines) is a value of its own, so a
 * key printed line by line is scrubbed on every line. A value shorter than REDACT_MIN_LENGTH characters after trimming is not scrubbed:
 * a four-digit port or a word like `staging` would wreck ordinary text, and such a value guards
 * nothing worth the damage. Longer values are replaced first, so one that contains another is
 * replaced whole, and a stream holds a whole value back while it may still be the start of a
 * longer one.
 *
 * What it cannot catch: a value the hub does not hold (a token an agent finds in a file, one typed
 * into chat that was never saved; pattern-based detection is parked); a transformed value (base64,
 * hex, URL- or JSON-escaped, split by the model into pieces, reversed, its case changed); a value
 * saved, or a plain variable made a secret, after the turn it appears in had started (that turn
 * scrubs with the set it loaded; the next turn and every reload catch it); text agents write through hub tools into the board, the library
 * or plans, which those tables store as written; and transcripts stored before this pass existed,
 * which are scrubbed when read back, not rewritten.
 */

export const REDACT_MIN_LENGTH = 8;

interface Needle {
  value: string;
  replacement: string;
}

export interface StreamRedactor {
  // the text safe to send now: scrubbed, minus a tail that may still become a value (the start of
  // one, or a whole value that may be the start of a longer one)
  push: (chunk: string) => string;
  // the held tail, scrubbed: nothing more is coming, so it can no longer become a longer value
  flush: () => string;
}

export interface Redactor {
  // false when the user holds no value long enough to scrub: everything passes as it is
  active: boolean;
  text: (text: string) => string;
  // strings anywhere inside arrays and plain objects; the input itself is never changed, and is
  // returned as it is when nothing in it needed scrubbing
  value: <T>(value: T) => T;
  stream: () => StreamRedactor;
  /*
   * The first `max` characters (code points, as Postgres's left() counts them) of the text with
   * every value scrubbed first, so a value the cut would split is never shown in part. Only the
   * first max + `reach` characters are read, and whether the text goes on past them: a reader that
   * cuts in SQL hands over its first max + reach + 1 characters and gets the same answer as with the
   * whole text.
   */
  cut: (text: string, max: number) => string;
  // the length of the longest value, 0 with none: how far past a cut a value can reach
  reach: number;
  // a text that is still growing (a tool input being typed), scrubbed, minus the tail that may be
  // where a value starts: what a preview of it may show
  settled: (text: string) => string;
}

// The first `max` code points.
const firstPoints = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join('');
};

// A line of a key file that only says what the file is; it holds no secret and would only wreck
// ordinary text that mentions a key.
const PEM_BOUNDARY = /^-----(?:BEGIN|END) [A-Z0-9 ]+-----$/;

/*
 * Each line of a multi-line value that is long enough to guard something, trimmed: a key printed
 * line by line (`cat` through a pager, a log that wraps, an agent that prints it in pieces) matches
 * no whole-value needle, but every line is the secret's own. A line shorter than REDACT_MIN_LENGTH
 * after trimming, and a PEM BEGIN or END line, is left out. O(n) time and memory in the value.
 */
const secretLines = (value: string): Array<string> =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= REDACT_MIN_LENGTH && !PEM_BOUNDARY.test(line));

const needlesOf = (entries: ReadonlyArray<RedactionEntry>): Array<Needle> => {
  const byValue = new Map<string, string>();
  for (const { label, value } of entries) {
    const trimmed = value.trim();
    if (trimmed.length < REDACT_MIN_LENGTH) continue;
    const variants = /[\r\n]/.test(trimmed)
      ? [
          trimmed.replaceAll(/\r\n/g, '\n'),
          trimmed.replaceAll(/\r?\n/g, '\r\n'),
          ...secretLines(trimmed),
        ]
      : [trimmed];
    for (const variant of variants) {
      if (!byValue.has(variant)) byValue.set(variant, `[secret: ${label}]`);
    }
  }
  return [...byValue]
    .map(([value, replacement]) => ({ value, replacement }))
    .sort((a, b) => b.value.length - a.value.length);
};

// The length of the longest tail of `text` that is the start of some value, but not a whole one.
const heldLength = (text: string, needles: ReadonlyArray<Needle>): number => {
  let longest = 0;
  for (const { value } of needles) {
    const first = value[0] ?? '';
    for (let i = Math.max(0, text.length - value.length + 1); i < text.length; i += 1) {
      if (text.length - i <= longest) break;
      if (text[i] === first && value.startsWith(text.slice(i))) {
        longest = text.length - i;
        break;
      }
    }
  }
  return longest;
};

/*
 * Where a text that may still go on can be split, so the part before is scrubbed and sent while the
 * rest waits: before the longest tail that is the start of a value (heldLength), and before any
 * whole value that runs across that point. A whole value there may be the start of a longer one
 * (`abcdefgh` of `abcdefghijkl`), which only the text still to come can show; sending it scrubbed
 * as the shorter one would let the rest of the longer one out after it.
 */
const splitPoint = (text: string, needles: ReadonlyArray<Needle>): number => {
  let at = text.length - heldLength(text, needles);
  for (let moved = true; moved;) {
    moved = false;
    for (const { value } of needles) {
      // every start from here up to `at` runs across it
      const found = text.indexOf(value, Math.max(0, at - value.length + 1));
      if (found !== -1 && found < at) {
        at = found;
        moved = true;
      }
    }
  }
  return at;
};

export const createRedactor = (entries: ReadonlyArray<RedactionEntry>): Redactor => {
  const needles = needlesOf(entries);
  const shortest = needles.at(-1)?.value.length ?? Number.POSITIVE_INFINITY;
  const reach = needles[0]?.value.length ?? 0;

  const text = (input: string): string => {
    if (input.length < shortest) return input;
    let out = input;
    for (const { value, replacement } of needles) {
      if (out.includes(value)) out = out.replaceAll(value, replacement);
    }
    return out;
  };

  const deep = (input: unknown): unknown => {
    if (typeof input === 'string') return text(input);
    if (Array.isArray(input)) {
      const out: Array<unknown> = input.map((item: unknown) => deep(item));
      return out.some((item, i) => item !== input[i]) ? out : input;
    }
    if (input !== null && typeof input === 'object') {
      const fields = Object.entries(input);
      const out = fields.map(([key, item]): [string, unknown] => [key, deep(item)]);
      return out.some(([, item], i) => item !== fields[i]?.[1]) ? Object.fromEntries(out) : input;
    }
    return input;
  };

  const settled = (input: string): string =>
    needles.length === 0 ? input : text(input.slice(0, splitPoint(input, needles)));

  // The held text is kept as it came, so a value that runs on into the next chunk is still whole
  // when it is scrubbed.
  const stream = (): StreamRedactor => {
    let held = '';
    return {
      push: (chunk) => {
        if (needles.length === 0) return chunk;
        const raw = held + chunk;
        const at = splitPoint(raw, needles);
        held = raw.slice(at);
        return text(raw.slice(0, at));
      },
      flush: () => {
        const out = text(held);
        held = '';
        return out;
      },
    };
  };

  // A value that starts before `max` ends before max + reach, so the window holds it whole. When the
  // text goes on past the window, the window's own tail may be the start of a value that runs on, so
  // it is left out as a stream would hold it.
  const cut = (input: string, max: number): string => {
    if (needles.length === 0) return firstPoints(input, max);
    const end = max + reach;
    const window = firstPoints(input, end);
    // the window is shorter than the text only when the text has more than `end` characters
    return firstPoints(window.length < input.length ? settled(window) : text(window), max);
  };

  return {
    active: needles.length > 0,
    text,
    value: <T>(input: T): T => (needles.length === 0 ? input : (deep(input) as T)),
    stream,
    cut,
    reach,
    settled,
  };
};

export const NO_REDACTION: Redactor = createRedactor([]);
