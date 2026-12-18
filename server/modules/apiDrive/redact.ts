import { REDACTED } from '../../../shared/validation/ApiExchanges';
import type { Redactor } from '../secrets';

const SECRET_NAME_WORDS = [
  'authorization',
  'authorisation',
  'authentication',
  'cookie',
  'token',
  'secret',
  'password',
  'passwd',
  'passphrase',
  'api[-_ ]?key',
  'private[-_ ]?key',
  'access[-_ ]?key',
  'session',
  'csrf',
  'xsrf',
  'credential',
  'signature',
].join('|');
const SENSITIVE_NAME = new RegExp(SECRET_NAME_WORDS, 'i');
const MIN_ECHOED_SECRET = 8;
const QUOTED_SENSITIVE_PAIR = new RegExp(
  `("[^"\\\\]*(?:${SECRET_NAME_WORDS})[^"\\\\]*"\\s*:\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|[^,}\\]\\s][^,}\\]]*)`,
  'gi',
);

const QUERY_SENSITIVE_PAIR = new RegExp(
  `([?&][^=&]*(?:${SECRET_NAME_WORDS})[^=&]*=)([^&#]*)`,
  'gi',
);

const decodedQueryValue = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export interface Scrubber {
  path: (path: string) => string;
  headers: (headers: ReadonlyArray<readonly [string, string]>) => Array<[string, string]>;
  body: (text: string) => string;
  text: (text: string) => string;
}

const secretPartsOf = (value: string): Array<string> => {
  const parts = [value.trim()];
  const afterScheme = /^\S+\s+(\S.*)$/.exec(value.trim());
  if (afterScheme?.[1] !== undefined) parts.push(afterScheme[1].trim());
  return parts.filter((part) => part.length >= MIN_ECHOED_SECRET);
};

const redactedJson = (value: unknown, collect: (secret: string) => void): unknown => {
  if (Array.isArray(value)) return value.map((item: unknown) => redactedJson(item, collect));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]): [string, unknown] => {
        if (!SENSITIVE_NAME.test(key)) return [key, redactedJson(item, collect)];
        if (typeof item === 'string') collect(item);
        return [key, REDACTED];
      }),
    );
  }
  return value;
};

const redactedStructure = (text: string, collect: (secret: string) => void): string => {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(redactedJson(JSON.parse(text), collect), null, 2);
    } catch {
      return text.replaceAll(QUOTED_SENSITIVE_PAIR, `$1"${REDACTED}"`);
    }
  }
  return text;
};

export const createScrubber = (owner: Redactor): Scrubber => {
  const echoes = new Set<string>();
  const collect = (secret: string): void => {
    for (const part of secretPartsOf(secret)) echoes.add(part);
  };
  const masked = (text: string): string => {
    let out = text;
    for (const echo of echoes) out = out.replaceAll(echo, REDACTED);
    return out;
  };
  const text = (input: string): string => owner.text(masked(input));
  return {
    path: (path) =>
      text(
        path.replaceAll(QUERY_SENSITIVE_PAIR, (_pair, name: string, value: string) => {
          collect(decodedQueryValue(value));
          return `${name}${REDACTED}`;
        }),
      ),
    headers: (headers) =>
      headers.map(([name, value]): [string, string] => {
        if (!SENSITIVE_NAME.test(name)) return [name, text(value)];
        collect(value);
        return [name, REDACTED];
      }),
    body: (input) => text(redactedStructure(input, collect)),
    text,
  };
};
