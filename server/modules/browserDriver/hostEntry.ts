import { getDomain } from 'tldts';
import * as v from 'valibot';
import { BrowserAllowedHostInputSchema } from '../../../shared/validation/BrowserAllowedHost';
import { hostRefusal } from '../sandbox';

export const DEFAULT_HTTPS_PORT = 443;
const WILDCARD_PREFIX = '*.';
const TRAILING_DOT = /\.$/;

export interface HostEntry {
  host: string;
  port: number;
}

export type HostEntryParse = { ok: true; entry: HostEntry } | { ok: false; reason: string };

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const NOT_A_HOST_CHARACTERS = /[/?#@\\\s]/;

const refused = (reason: string): HostEntryParse => ({ ok: false, reason });

const isRegistrableOrDeeper = (name: string): boolean =>
  getDomain(name, { allowPrivateDomains: true }) !== null;

const authorityOf = (trimmed: string): string =>
  SCHEME.test(trimmed) ? (trimmed.replace(SCHEME, '').split(/[/?#]/)[0] ?? '') : trimmed;

const authorityRefusal = (trimmed: string, authority: string): string | null => {
  const hasScheme = SCHEME.test(trimmed);
  if (hasScheme && !/^https:\/\//i.test(trimmed)) {
    return 'Only https hosts are allowed; give the host, or an https:// address';
  }
  if (authority.includes('@')) return 'A host with a user name or password is refused';
  if (!hasScheme && NOT_A_HOST_CHARACTERS.test(authority)) {
    return 'Give a host name, such as dev.example.com, not a path or an address with extras';
  }
  return null;
};

const wildcardRefusal = (authority: string, named: string): string | null => {
  if (!named.includes('*')) return null;
  return authority === '*'
    ? 'A bare * is refused; list hosts by name, or *.example.com for a domain'
    : 'A wildcard is accepted only as the whole leftmost label, as in *.example.com';
};

export const parseHostEntry = (text: string): HostEntryParse => {
  const trimmed = text.trim();
  const authority = authorityOf(trimmed);
  const problem = authorityRefusal(trimmed, authority);
  if (problem !== null) return refused(problem);
  const wildcard = authority.startsWith(WILDCARD_PREFIX);
  const named = wildcard ? authority.slice(WILDCARD_PREFIX.length) : authority;
  const wildcardProblem = wildcardRefusal(authority, named);
  if (wildcardProblem !== null) return refused(wildcardProblem);
  const parsed = URL.parse(`https://${named}`);
  if (parsed === null || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    return refused('Not a host name, such as dev.example.com');
  }
  const hostProblem = hostRefusal(parsed.hostname);
  if (hostProblem !== null) return refused(`${parsed.hostname} is refused: ${hostProblem}`);
  const hostname = parsed.hostname.replace(TRAILING_DOT, '');
  if (wildcard && !isRegistrableOrDeeper(hostname)) {
    return refused(
      `${WILDCARD_PREFIX}${hostname} is refused: ${hostname} is a public suffix, shared by many unrelated sites`,
    );
  }
  const port = parsed.port === '' ? DEFAULT_HTTPS_PORT : Number(parsed.port);
  if (port < 1) return refused('The port must be from 1 to 65535');
  return { ok: true, entry: { host: `${wildcard ? WILDCARD_PREFIX : ''}${hostname}`, port } };
};

export const HostEntryInputSchema = v.pipe(
  BrowserAllowedHostInputSchema,
  v.rawTransform(({ dataset, addIssue, NEVER }): HostEntry => {
    const parsed = parseHostEntry(dataset.value.host);
    if (parsed.ok) return parsed.entry;
    addIssue({
      message: parsed.reason,
      path: [
        {
          type: 'object',
          origin: 'value',
          input: dataset.value,
          key: 'host',
          value: dataset.value.host,
        },
      ],
    });
    return NEVER;
  }),
);

export const listedEntryFor = (
  entries: ReadonlyArray<HostEntry>,
  host: string,
  port: number,
): HostEntry | null => {
  const name = host.toLowerCase().replace(TRAILING_DOT, '');
  return (
    entries.find((entry) => {
      if (entry.port !== port) return false;
      if (!entry.host.startsWith(WILDCARD_PREFIX)) return entry.host === name;
      const domain = entry.host.slice(WILDCARD_PREFIX.length);
      return name === domain || name.endsWith(`.${domain}`);
    }) ?? null
  );
};
