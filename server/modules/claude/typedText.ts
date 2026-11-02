/*
 * The text the model is typing into a tool call, read from the call's input JSON while it is still
 * being written (the stream's input_json_delta pieces joined, claude/toolEvents.ts). That is the
 * last string value in the input, at any depth: the string the model is in the middle of when the
 * input stops short, otherwise the last one it finished. A file's content, a command and a
 * dispatch brief are all that string while they are written, and a call that writes two (an edit's
 * old text and then its new text) shows each as it is typed. A string that is an object's key is
 * never the answer. Null while no string value has begun.
 *
 * The input is cut anywhere, so the end of it can be half an escape (`\` or `\u00`), which is left
 * off rather than shown, and half a surrogate pair, whose lone first half is left off too.
 */

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

const FOUR_HEX = /^[\da-f]{4}$/i;
const LONE_HIGH_SURROGATE = /[\uD800-\uDBFF]$/;

interface Scanned {
  readonly value: string;
  /** The closing quote was reached; false when the input ends inside the string. */
  readonly closed: boolean;
  /** Where to carry on: after the closing quote, or the end of the input. */
  readonly end: number;
}

// The string whose opening quote is just before `from`, with its escapes decoded.
const scanString = (json: string, from: number): Scanned => {
  const special = /["\\]/g;
  let value = '';
  let at = from;
  for (;;) {
    special.lastIndex = at;
    const hit = special.exec(json);
    if (hit === null) {
      value += json.slice(at);
      break;
    }
    value += json.slice(at, hit.index);
    if (hit[0] === '"') {
      return { value, closed: true, end: hit.index + 1 };
    }
    const next = json[hit.index + 1];
    if (next === undefined) {
      break;
    }
    if (next === 'u') {
      const hex = json.slice(hit.index + 2, hit.index + 6);
      if (hex.length < 4) {
        break;
      }
      if (FOUR_HEX.test(hex)) {
        value += String.fromCharCode(Number.parseInt(hex, 16));
      }
      at = hit.index + 6;
    } else {
      value += SIMPLE_ESCAPES[next] ?? next;
      at = hit.index + 2;
    }
  }
  return { value: value.replace(LONE_HIGH_SURROGATE, ''), closed: false, end: json.length };
};

interface Container {
  readonly object: boolean;
  /** In an object: the next string is a key, not a value. */
  key: boolean;
}

export const typedText = (json: string): string | null => {
  const stack: Array<Container> = [];
  let latest: string | null = null;
  let at = 0;
  while (at < json.length) {
    const char = json[at];
    if (char === '"') {
      const scanned = scanString(json, at + 1);
      const top = stack[stack.length - 1];
      if (top?.object === true && top.key) {
        top.key = false;
      } else {
        latest = scanned.value;
      }
      if (!scanned.closed) {
        break;
      }
      at = scanned.end;
    } else {
      if (char === '{') {
        stack.push({ object: true, key: true });
      } else if (char === '[') {
        stack.push({ object: false, key: false });
      } else if (char === '}' || char === ']') {
        stack.pop();
      } else if (char === ',') {
        const top = stack[stack.length - 1];
        if (top?.object === true) {
          top.key = true;
        }
      }
      at += 1;
    }
  }
  return latest;
};
