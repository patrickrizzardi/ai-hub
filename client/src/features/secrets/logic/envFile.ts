/*
 * Reads the text of a .env file in the browser, so nothing leaves it until the owner imports. The
 * forms a .env file takes in practice:
 *
 *   NAME=value               the value up to an unquoted `#` that follows a space, trimmed
 *   export NAME=value        `export ` is dropped
 *   NAME="two\nlines"        double quotes: \n, \r, \t, \" and \\ are read as escapes, and the
 *                            value may run over several lines until the closing quote
 *   NAME='as written'        single quotes: nothing is an escape; may run over several lines
 *   # a comment, blank line  ignored
 *
 * A line that is none of these (no `=`, or a quote never closed) is left out and its number
 * reported. A name given twice keeps its last value, as a shell sourcing the file would.
 */

export interface EnvVariable {
  readonly envName: string;
  readonly value: string;
  /** The 1-based line the variable starts on. */
  readonly line: number;
}

export interface ParsedEnvFile {
  /** One per name, in the order each name first appears. */
  readonly variables: ReadonlyArray<EnvVariable>;
  /** The 1-based numbers of lines that could not be read as a variable. */
  readonly unreadable: ReadonlyArray<number>;
}

const escapes: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
  '"': '"',
  '\\': '\\',
};

/** A double-quoted value from `text` (which starts after the opening quote): its end and value. */
const readDoubleQuoted = (text: string): { value: string; end: number } | null => {
  let value = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '"') {
      return { value, end: index };
    }
    if (char === '\\' && index + 1 < text.length) {
      const next = text.charAt(index + 1);
      value += escapes[next] ?? `\\${next}`;
      index += 1;
    } else {
      value += char;
    }
  }
  return null;
};

/** A single-quoted value from `text` (which starts after the opening quote): read as written. */
const readSingleQuoted = (text: string): { value: string; end: number } | null => {
  const end = text.indexOf("'");
  return end === -1 ? null : { value: text.slice(0, end), end };
};

/** The unquoted value: up to a `#` that follows whitespace, trimmed. */
const unquoted = (rest: string): string => {
  const comment = /\s#/.exec(rest);
  return (comment === null ? rest : rest.slice(0, comment.index)).trim();
};

const assignment = /^\s*(?:export\s+)?([^=\s]+)\s*=\s?(.*)$/s;

/**
 * The value that starts in `rest` on line `next - 1`, and the index of the line after it: a quoted
 * value may run on over the following lines until its closing quote. Null for a quote never closed.
 */
const readValue = (
  rest: string,
  lines: ReadonlyArray<string>,
  next: number,
): { value: string; next: number } | null => {
  const quote = rest.charAt(0);
  if (quote !== '"' && quote !== "'") {
    return { value: unquoted(rest), next };
  }
  let body = rest.slice(1);
  for (let consumed = next; ; consumed += 1) {
    const closed = quote === '"' ? readDoubleQuoted(body) : readSingleQuoted(body);
    if (closed !== null) {
      return { value: closed.value, next: consumed };
    }
    if (consumed >= lines.length) {
      return null;
    }
    body += `\n${lines[consumed] ?? ''}`;
  }
};

export const parseEnvFile = (text: string): ParsedEnvFile => {
  const lines = text.split(/\r?\n/);
  const byName = new Map<string, EnvVariable>();
  const unreadable: Array<number> = [];
  let index = 0;
  while (index < lines.length) {
    const lineNumber = index + 1;
    const line = lines[index] ?? '';
    index += 1;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }
    const match = assignment.exec(line);
    const envName = match?.[1];
    const read =
      match === null || envName === undefined
        ? null
        : readValue((match[2] ?? '').trimStart(), lines, index);
    if (read === null || envName === undefined) {
      unreadable.push(lineNumber);
      continue;
    }
    index = read.next;
    const held = byName.get(envName);
    byName.set(envName, { envName, value: read.value, line: held?.line ?? lineNumber });
  }
  return { variables: [...byName.values()], unreadable };
};
