import * as v from 'valibot';
import { TriggerPathSchema } from '../../../shared/validation/Board';
import { shortSha } from '../git/git';
import { entryAt, grepCommit, PatternError, readBlob, treeEntries } from '../git/repoRead';
import type { TreeEntry } from '../git/repoRead';
import { repoPath } from '../worktrees/paths';
import { defaultTip } from '../worktrees/shared';

/*
 * recon: what a planner or a lead reads of a project's code, and the citations it can hand on. Every
 * read is of one commit, the tip of the project's default branch in the hub's repository (the same
 * place and the same sha a card is stamped with when planning files it, board/execution.ts
 * projectTip), by git object (git/repoRead.ts), so nothing outside the repository is reachable and
 * nothing is written. No model runs here.
 *
 * A request is one of:
 *  - path: a file (numbered lines, from `fromLine`) or a folder (its entries);
 *  - grep: matching lines of the commit, under `in` when given;
 *  - paths: several paths read as one request, with `question` echoed above them as a label (the
 *    tool does not answer it).
 * The answer is text: a header with the commit, one section per request, and last the citation list,
 * one `path:start-end` per line (a folder is its bare path), which is the form a card's link takes
 * (execution.ts citedPath drops the range; the planning O9 touches path accepts it, rapid.ts).
 *
 * When the project has no repository the hub reads, the answer is one line saying so and no
 * citations: a citation with no commit cannot be trusted.
 */

export const RECON_CAPS = {
  requests: 10,
  pathsPerRequest: 10,
  lines: 200,
  excerptBytes: 16_000,
  callBytes: 60_000,
  hits: 50,
  hitText: 200,
  entries: 200,
} as const;

export interface ReconRequest {
  path?: string | undefined;
  paths?: Array<string> | undefined;
  question?: string | undefined;
  grep?: string | undefined;
  in?: string | undefined;
  fromLine?: number | undefined;
}

export interface ReconProject {
  id: number;
  name: string;
  status: string;
  githubUrl: string | null;
  hubCheckout: boolean;
}

export interface Section {
  lines: Array<string>;
  citations: Array<string>;
  // the request was refused (its first line says why), as opposed to answered with what is there
  refused?: true;
}

interface Run {
  repoDir: string;
  sha: string;
  // output bytes the call may still spend
  left: number;
}

const refusal = (what: string, why: string): Section => ({
  lines: [`${what}: refused. ${why}`],
  citations: [],
  refused: true,
});

// Why a path is not one recon reads, or its cleaned form (no trailing slash).
const cleanPath = (raw: string): { path: string } | { problem: string } => {
  const parsed = v.safeParse(TriggerPathSchema, raw);
  if (!parsed.success) {
    return {
      problem: `${parsed.issues[0].message}. Recon reads only inside the project's repository, by path from its root, such as server/modules/board`,
    };
  }
  const path = parsed.output.replace(/\/+$/u, '');
  return path === ''
    ? { problem: 'Name a file or a folder below the root; grep without `in` searches everything' }
    : { path };
};

const listEntry = (entry: TreeEntry): string => {
  if (entry.type === 'tree') return `${entry.name}/`;
  if (entry.type === 'commit') return `${entry.name} (submodule, not read)`;
  return entry.mode === '120000' ? `${entry.name} (symlink)` : entry.name;
};

const folder = async (run: Run, path: string, entry: TreeEntry): Promise<Section> => {
  const { entries, complete } = await treeEntries(run.repoDir, entry.oid);
  const shown = entries.slice(0, RECON_CAPS.entries);
  const cut = !complete || entries.length > shown.length;
  const body = shown.map((one) => `  ${listEntry(one)}`);
  run.left -= body.join('\n').length;
  return {
    lines: [
      `${path}/ is a folder with ${cut ? `more than ${shown.length}` : shown.length} entries${cut ? ` (the first ${RECON_CAPS.entries} are listed)` : ''}:`,
      ...body,
    ],
    citations: [path],
  };
};

const isBinary = (bytes: Buffer): boolean => bytes.subarray(0, 8000).includes(0);

const file = async (
  run: Run,
  path: string,
  entry: TreeEntry,
  fromLine: number,
): Promise<Section> => {
  const { bytes, truncated } = await readBlob(run.repoDir, entry.oid);
  if (isBinary(bytes)) {
    return {
      lines: [`${path} is a binary file (${bytes.length} bytes), not shown.`],
      citations: [],
    };
  }
  if (bytes.length === 0) return { lines: [`${path} is an empty file.`], citations: [path] };
  const all = bytes.toString('utf8').split('\n');
  if (all.at(-1) === '') all.pop();
  const total = all.length;
  const totalText = truncated ? `${total}+ (only the first 2 MB were read)` : String(total);
  if (fromLine > total) {
    return refusal(path, `fromLine ${fromLine} is past the end: the file has ${totalText} lines.`);
  }
  const budget = Math.min(RECON_CAPS.excerptBytes, run.left);
  const shown: Array<string> = [];
  let used = 0;
  let cutBy: 'lines' | 'bytes' | null = null;
  for (let at = fromLine - 1; at < total; at += 1) {
    if (shown.length === RECON_CAPS.lines) {
      cutBy = 'lines';
      break;
    }
    const text = all[at] ?? '';
    if (used + text.length > budget) {
      cutBy = 'bytes';
      // a first line longer than the whole budget is shown cut, so a minified file still answers
      if (shown.length === 0) {
        shown.push(`${text.slice(0, Math.max(budget, 0))} [line cut at ${budget} bytes]`);
        used += budget;
      }
      break;
    }
    shown.push(text);
    used += text.length + 8;
  }
  run.left -= used;
  const end = fromLine + shown.length - 1;
  const width = String(end).length;
  const numbered = shown.map(
    (text, index) => `${String(fromLine + index).padStart(width)}  ${text}`,
  );
  const more =
    cutBy === null && !truncated
      ? []
      : [
          `[stopped at the ${cutBy === 'bytes' ? `${RECON_CAPS.excerptBytes}-byte` : `${RECON_CAPS.lines}-line`} cap${cutBy === null ? ' (the file is longer than the 2 MB read)' : `; the file has ${totalText} lines, send fromLine ${end + 1} for the next part`}]`,
        ];
  return {
    lines: [`${path} lines ${fromLine}-${end} of ${totalText}:`, ...numbered, ...more],
    citations: [`${path}:${fromLine}-${end}`],
  };
};

const readOne = async (run: Run, raw: string, fromLine: number): Promise<Section> => {
  const cleaned = cleanPath(raw);
  if ('problem' in cleaned) return refusal(raw, cleaned.problem);
  const { path } = cleaned;
  if (run.left <= 0) {
    return refusal(
      path,
      `This call's ${RECON_CAPS.callBytes}-byte output cap was used by the requests above. Ask for it in a call of its own.`,
    );
  }
  const entry = await entryAt(run.repoDir, run.sha, path);
  if (entry === null) {
    return refusal(path, `Nothing is at that path in commit ${shortSha(run.sha)}.`);
  }
  if (entry.type === 'tree') return folder(run, path, entry);
  if (entry.type === 'commit') {
    return refusal(path, 'It is a submodule, which recon does not enter.');
  }
  if (entry.mode === '120000') {
    const { bytes } = await readBlob(run.repoDir, entry.oid);
    return {
      lines: [
        `${path} is a symlink to ${bytes.toString('utf8').slice(0, 300)}; recon does not follow it.`,
      ],
      citations: [],
    };
  }
  return file(run, path, entry, fromLine);
};

/*
 * One file or folder of one commit of the repository in `repoDir`, as recon reads a path: its path
 * rules, its caps (RECON_CAPS) and its answer, for git_read, which names the commit itself (an
 * agent's branch, tag or sha) instead of the default branch's tip. Citations are not meant to be
 * used from here: a card's link is read against the commit the card was filed at.
 */
export const readPathAt = async (
  repoDir: string,
  sha: string,
  path: string,
  fromLine: number,
): Promise<Section> => readOne({ repoDir, sha, left: RECON_CAPS.callBytes }, path, fromLine);

const short = (text: string): string =>
  text.length > RECON_CAPS.hitText ? `${text.slice(0, RECON_CAPS.hitText)} [cut]` : text;

const search = async (run: Run, pattern: string, under: string | undefined): Promise<Section> => {
  const label = `grep "${pattern}"${under === undefined ? '' : ` in ${under}`}`;
  let scope: string | null = null;
  if (under !== undefined) {
    const cleaned = cleanPath(under);
    if ('problem' in cleaned) return refusal(label, cleaned.problem);
    scope = cleaned.path;
  }
  if (pattern.trim() === '') return refusal(label, 'The pattern is empty.');
  if (run.left <= 0) {
    return refusal(
      label,
      `This call's ${RECON_CAPS.callBytes}-byte output cap was used by the requests above. Ask for it in a call of its own.`,
    );
  }
  try {
    const { hits, more } = await grepCommit(run.repoDir, run.sha, pattern, {
      under: scope,
      max: RECON_CAPS.hits,
    });
    if (hits.length === 0) return { lines: [`${label}: no matches.`], citations: [] };
    const body = hits.map((hit) => `  ${hit.path}:${hit.line}  ${short(hit.text.trim())}`);
    run.left -= body.join('\n').length;
    return {
      lines: [
        `${label}: ${hits.length} ${hits.length === 1 ? 'match' : 'matches'}${more ? `, the first ${RECON_CAPS.hits} of more (narrow it with \`in\` or a tighter pattern)` : ''}:`,
        ...body,
      ],
      citations: hits.map((hit) => `${hit.path}:${hit.line}-${hit.line}`),
    };
  } catch (error) {
    if (error instanceof PatternError) return refusal(label, error.message);
    throw error;
  }
};

const present = (request: ReconRequest): Array<string> =>
  (['path', 'paths', 'grep'] as const).filter((key) => request[key] !== undefined);

const handle = async (run: Run, request: ReconRequest): Promise<Section> => {
  const named = present(request);
  if (named.length !== 1) {
    return refusal(
      'request',
      `Name exactly one of path, paths or grep (this one names ${named.length === 0 ? 'none' : named.join(' and ')}).`,
    );
  }
  const fromLine = request.fromLine ?? 1;
  if (request.path !== undefined) return readOne(run, request.path, fromLine);
  if (request.grep !== undefined) return search(run, request.grep, request.in);
  const paths = request.paths ?? [];
  if (paths.length === 0 || paths.length > RECON_CAPS.pathsPerRequest) {
    return refusal('paths', `Name 1 to ${RECON_CAPS.pathsPerRequest} paths.`);
  }
  const sections: Array<Section> = [];
  for (const path of paths) sections.push(await readOne(run, path, 1));
  return {
    lines: [
      ...(request.question === undefined
        ? []
        : [`Question (recon only reads; the answer is yours to draw): ${request.question}`]),
      ...sections.flatMap((section) => section.lines),
    ],
    citations: sections.flatMap((section) => section.citations),
  };
};

// Why the project's code cannot be read, as one line, or the commit it is read at.
const commitOf = async (
  project: ReconProject,
): Promise<{ sha: string } | { unreadable: string }> => {
  if (project.status !== 'ready' || !project.hubCheckout) {
    return {
      unreadable: `The hub has no repository of project ${project.name} that it can read (the project is ${project.status === 'ready' ? 'not on the hub layout yet' : project.status})`,
    };
  }
  try {
    const sha = await defaultTip(project.id, project.githubUrl !== null);
    return sha === null
      ? { unreadable: `The repository of project ${project.name} has no commit yet` }
      : { sha };
  } catch (error) {
    console.error(`Reading the tip of project ${project.id} for recon failed`, error);
    return { unreadable: `Git could not be read in the repository of project ${project.name}` };
  }
};

const unique = (items: ReadonlyArray<string>): Array<string> => [...new Set(items)];

export const recon = async (
  project: ReconProject,
  requests: ReadonlyArray<ReconRequest>,
): Promise<string> => {
  const commit = await commitOf(project);
  if ('unreadable' in commit) {
    return `Recon read nothing: ${commit.unreadable}, so there is no commit to cite.\ncitations: none`;
  }
  const { sha } = commit;
  const run: Run = { repoDir: repoPath(project.id), sha, left: RECON_CAPS.callBytes };
  const sections: Array<Section> = [];
  for (const [index, request] of requests.entries()) {
    if (index >= RECON_CAPS.requests) {
      sections.push(
        refusal(`request ${index + 1}`, `A call takes at most ${RECON_CAPS.requests} requests.`),
      );
      continue;
    }
    try {
      sections.push(await handle(run, request));
    } catch (error) {
      console.error(`Recon request ${index + 1} on project ${project.id} failed`, error);
      sections.push(refusal(`request ${index + 1}`, 'Git could not read it. Try again later.'));
    }
  }
  const citations = unique(sections.flatMap((section) => section.citations));
  return [
    `Recon of project ${project.name} (projectId ${project.id}), read at commit ${sha}, the tip of its default branch in the hub's repository. Read-only.`,
    `Caps: a file excerpt ${RECON_CAPS.lines} lines or ${RECON_CAPS.excerptBytes} bytes, ${RECON_CAPS.hits} grep hits, ${RECON_CAPS.entries} folder entries, ${RECON_CAPS.callBytes} bytes per call; whatever a cap cut says so where it was cut.`,
    ...sections.flatMap((section, index) => [
      '',
      `[${index + 1}] ${section.lines[0] ?? ''}`,
      ...section.lines.slice(1),
    ]),
    '',
    citations.length === 0
      ? 'citations: none'
      : `citations (commit ${shortSha(sha)}):\n${citations.join('\n')}`,
  ].join('\n');
};
