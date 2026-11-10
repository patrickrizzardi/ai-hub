import * as v from 'valibot';
import { TriggerPathSchema } from '../validation/Board';
import { splitCitation } from '../validation/Citation';
import { ShortText } from './answers';

/*
 * The docs card a rapid plan ends with (O13, shared/planning/sequences.ts): the answer's shape and
 * check, which existing docs the hub suggests with the question, and the done criteria the hub writes
 * on the card. Pure, so the
 * server (planning/reads.ts docCandidatesFor, planning/rapid.ts finishRapid) supplies the files and
 * the answers, and the rules are tested without a repository.
 *
 * A doc is a markdown file under docs/ (any depth), a README*.md anywhere, or a file directly in
 * .claude/rules/. It is suggested when its text mentions a path an O9 card touches (a citation's
 * line range dropped), or the folder holding a touched file (docNeedles). A mention starts where no path
 * character comes before it and ends where none follows, so server/a.ts is not found inside
 * server/a.tsx or lib/server/a.ts; it may go on into the folder (server/modules/board/plans.ts
 * mentions server/modules/board). A name with no / and no . (a top-level folder such as docs) is
 * only found followed by a /, since the bare word is prose.
 */

// The most docs an O13 answer names (the card stays a small edit, never a docs project).
export const DOCS_MAX = 6;

export const docChanges = ['update', 'new'] as const;

// O13: the docs this plan makes false or leaves missing, each by its path with whether it exists
// (update) or is added for a contract this plan changes (new), and the owner of the docs card; or
// none with a one-line reason, which makes no card. Exactly one of the two.
export const DocsAnswerSchema = v.strictObject({
  owner: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  docs: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          path: TriggerPathSchema,
          change: v.picklist(docChanges),
          why: ShortText,
        }),
      ),
      v.maxLength(DOCS_MAX),
    ),
  ),
  none: v.optional(v.literal(true)),
  reason: v.optional(ShortText),
});
export type DocsAnswer = v.InferOutput<typeof DocsAnswerSchema>;
export type DocPlan = NonNullable<DocsAnswer['docs']>[number];

// O13: docs with their owner, or none with a one-line reason; every doc a markdown file, named once.
export const docsProblem = (answer: DocsAnswer): string | null => {
  const docs = answer.docs ?? [];
  if (answer.none === true) {
    if (answer.docs !== undefined || answer.owner !== undefined) {
      return 'none goes alone with its reason: drop docs and owner, or drop none';
    }
    if (answer.reason === undefined) {
      return 'none needs reason: one line on why no doc needs changing (the plan changes nothing anyone documents, or it is a research plan)';
    }
    return /[\r\n]/u.test(answer.reason) ? 'reason is one line: no line breaks' : null;
  }
  if (answer.reason !== undefined) return 'reason goes with none: true, not with docs';
  if (docs.length === 0) {
    return 'Name the docs this plan makes false or leaves missing, or answer none: true with a one-line reason';
  }
  if (answer.owner === undefined) {
    return 'docs needs owner: the agent id that owns the docs card, yourself or an agent you lead';
  }
  const paths = docs.map((doc) => doc.path);
  const twice = paths.find((path, index) => paths.indexOf(path) !== index);
  if (twice !== undefined) return `${twice} is named twice`;
  const notMarkdown = docs.find((doc) => !doc.path.toLowerCase().endsWith('.md'));
  return notMarkdown === undefined
    ? null
    : `${notMarkdown.path} is not a markdown doc: name .md files only, with no line range`;
};

// The most docs the question suggests, and the most files it reads to find them.
export const DOC_CANDIDATES_MAX = 20;
export const DOC_FILES_READ_MAX = 200;

export interface DocCandidate {
  path: string;
  // the touched paths and folders it mentions, in the order the cards name them
  mentions: Array<string>;
}

export const isDocPath = (path: string): boolean => {
  if (!path.endsWith('.md')) return false;
  const parts = path.split('/');
  if ((parts.at(-1) ?? '').startsWith('README')) return true;
  if (parts[0] === 'docs' && parts.length > 1) return true;
  return parts.length === 3 && parts[0] === '.claude' && parts[1] === 'rules';
};

// What a doc is searched for: each touched path, and the folder holding each touched file (a last
// segment with a dot) when that folder is two levels deep or more (server/modules, not server, which
// nearly every doc mentions). Unique, in the order first named.
export const docNeedles = (touched: ReadonlyArray<string>): Array<string> => {
  const needles: Array<string> = [];
  const add = (needle: string): void => {
    if (needle !== '' && !needles.includes(needle)) needles.push(needle);
  };
  for (const raw of touched) {
    const path = splitCitation(raw).path.replace(/\/+$/u, '');
    add(path);
    const slash = path.lastIndexOf('/');
    const folder = slash === -1 ? '' : path.slice(0, slash);
    if (path.slice(slash + 1).includes('.') && folder.includes('/')) add(folder);
  }
  return needles;
};

const PATH_CHAR = /[\w./-]/u;
const NAME_CHAR = /[\w-]/u;

// Whether `text` mentions `needle` as a path (see the header).
const mentions = (text: string, needle: string): boolean => {
  const bare = !needle.includes('/') && !needle.includes('.');
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    const before = at === 0 ? '' : (text[at - 1] ?? '');
    const after = text[at + needle.length] ?? '';
    const next = text[at + needle.length + 1] ?? '';
    if (PATH_CHAR.test(before)) continue;
    if (bare) {
      if (after === '/') return true;
      continue;
    }
    if (NAME_CHAR.test(after)) continue;
    if (after === '.' && NAME_CHAR.test(next)) continue;
    return true;
  }
  return false;
};

/*
 * The docs among `files` that mention a path the plan's cards touch, the most mentions first and
 * then by path, at most DOC_CANDIDATES_MAX; `more` counts the matching docs left out.
 */
export const docCandidates = (
  files: ReadonlyArray<{ path: string; text: string }>,
  touched: ReadonlyArray<string>,
): { candidates: Array<DocCandidate>; more: number } => {
  const needles = docNeedles(touched);
  const found = files
    .filter((file) => isDocPath(file.path))
    .map((file) => ({
      path: file.path,
      mentions: needles.filter((needle) => mentions(file.text, needle)),
    }))
    .filter((candidate) => candidate.mentions.length > 0)
    // paths are unique, so two docs never tie on both
    .sort((a, b) => b.mentions.length - a.mentions.length || (a.path < b.path ? -1 : 1));
  return {
    candidates: found.slice(0, DOC_CANDIDATES_MAX),
    more: Math.max(0, found.length - DOC_CANDIDATES_MAX),
  };
};

// The docs card's done criteria, written by the hub: per doc, its changed claims cite their code and
// none describes what the code no longer does (a new doc also covers what it was added for), and
// last, nothing else was changed.
export const docsCriteria = (docs: ReadonlyArray<DocPlan>): Array<string> => [
  ...docs.flatMap((doc) => [
    ...(doc.change === 'new'
      ? [`${doc.path} exists and describes the contract it was added for: ${doc.why}`]
      : []),
    `Every changed or added claim in ${doc.path} cites the code it describes as path:start-end at the plan's final commit`,
    `No sentence in ${doc.path} describes behavior the code no longer has`,
  ]),
  'No doc this plan did not need to change was changed',
];
