import type { GitOps } from '../claude/tools/contract';
import { githubApi } from '../github/client';
import { pause } from '../github/pause';
import { readPull, pullOf } from '../worktrees/github';
import type { PullSummary } from '../worktrees/github';
import { gitTokenOf } from '../worktrees/project';
import { checkPath, OUTPUT_CAP, pullLine } from './hubGitContext';
import type { Fence, GitContext } from './hubGitContext';

/*
 * The pull request reads that take no worktree and no branch (claude/tools/github.ts pr_list,
 * pr_diff), over GitHub's REST API with the owner's token, in the session's project's repository.
 *
 * pr_list. GitHub works a pull request's mergeability out lazily, and its list endpoint never
 * carries it: a pull request's own endpoint does, and answers null while GitHub is still working
 * it out (asking is what starts the work). So each listed open pull request is read on its own
 * (PARALLEL_READS at a time), and the ones that still read null are asked again, up to
 * UNKNOWN_RETRY_WAITS_MS.length more times, waiting that long before each round. One still null
 * after the last round is shown as unknown, saying so: a guess would be read as a verdict.
 * GitHub's `mergeable_state` is the REST name of GraphQL's mergeStateStatus (dirty, clean, behind,
 * blocked, unstable, draft, has_hooks), so the REST read gives the same answer with the client the
 * hub already has. The list is cut at MAX_LISTED, so a call costs one request per page of the list
 * (100 pull requests, up to 20 pages), one per listed open pull request, and one per unknown one
 * per retry round: at most about 20 + 50 + 150 of the owner's 5,000 requests an hour. Time and
 * memory are O(p) in the p pull requests GitHub lists (at most 2,000), plus at most 6 seconds of
 * retry waits.
 *
 * pr_diff. A pull request's files come from GET .../pulls/:n/files (GitHub holds at most 3,000),
 * each with its own patch, which GitHub leaves out for a file that is binary or too large. Time
 * and memory are O(f + b) in the f files and b patch bytes read; the answer is cut at OUTPUT_CAP.
 */

// the most pull requests one pr_list answer shows
export const MAX_LISTED = 50;
const PARALLEL_READS = 5;
// the waits before each re-read of pull requests GitHub had not worked out yet
export const UNKNOWN_RETRY_WAITS_MS = [1_000, 2_000, 3_000];
// the files named in a pr_diff's summary before it says "and N more"
const SUMMARY_FILES = 300;
// room kept in a pr_diff answer for its header and the markers around each file
const DIFF_RESERVE = 2_000;

interface ListedPull {
  number: number;
  state?: string;
  merged_at?: string | null;
  draft?: boolean;
  title?: string;
  html_url?: string;
  user?: { login?: string };
  head?: { sha?: string; ref?: string };
  base?: { ref?: string };
  created_at?: string;
  updated_at?: string;
}

interface Listed {
  pull: PullSummary;
  author: string;
}

interface ChangedFile {
  filename: string;
  status?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
  previous_filename?: string;
}

// Runs `work` on every item, PARALLEL_READS at a time, keeping the order.
const inBatches = async <T, R>(
  items: ReadonlyArray<T>,
  work: (item: T) => Promise<R>,
): Promise<Array<R>> => {
  const results: Array<R> = [];
  for (let start = 0; start < items.length; start += PARALLEL_READS) {
    results.push(...(await Promise.all(items.slice(start, start + PARALLEL_READS).map(work))));
  }
  return results;
};

const isUnknown = (pull: PullSummary): boolean => pull.state === 'open' && pull.mergeable === null;

// What GitHub says of one pull request merging, in the words an agent answers "does it conflict" from.
const mergeText = (pull: PullSummary): string => {
  if (pull.state !== 'open') return pull.merged ? 'merged' : 'closed';
  if (pull.mergeable === null) return 'unknown';
  if (!pull.mergeable) return `CONFLICTS (${pull.mergeableState})`;
  return `no conflicts (${pull.mergeableState})`;
};

const listLine = ({ pull, author }: Listed, fence: Fence): string =>
  `#${pull.number} ${pull.merged ? 'merged' : pull.state}${pull.draft ? ' (draft)' : ''} ${fence(pull.title)} by ${fence(author)}: ${fence(pull.headRef)} into ${fence(pull.baseRef)}; merge: ${mergeText(pull)} ${fence(pull.url)}`;

type PullReadOps = 'prList' | 'prDiff';

export const pullReadOps = (ctx: GitContext): Pick<GitOps, PullReadOps> => {
  const { userId, guarded, projectOf } = ctx;

  return {
    prList: async ({ state = 'open', base, author }) =>
      guarded('mcp__hub__pr_list', async (fence) => {
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const query = `state=${state}&sort=updated&direction=desc&per_page=100${base === undefined ? '' : `&base=${encodeURIComponent(base)}`}`;
        const page = await githubApi.list<ListedPull>(
          token,
          `/repos/${project.slug}/pulls?${query}`,
        );
        // REST has no author filter; logins are case-insensitive on GitHub
        const matching = page.items.filter(
          (pull) =>
            author === undefined || (pull.user?.login ?? '').toLowerCase() === author.toLowerCase(),
        );
        const shown = matching.slice(0, MAX_LISTED);
        const listed: Array<Listed> = shown.map((pull) => ({
          pull: pullOf(pull),
          author: pull.user?.login ?? 'someone',
        }));
        // read each open pull request itself, since only that carries `mergeable`
        const reads = await inBatches(
          listed.filter(({ pull }) => pull.state === 'open'),
          async ({ pull }) => readPull(token, project.slug, pull.number),
        );
        const latest = new Map(reads.map((pull) => [pull.number, pull]));
        let rounds = 0;
        for (const waitMs of UNKNOWN_RETRY_WAITS_MS) {
          const unknown = [...latest.values()].filter(isUnknown);
          if (unknown.length === 0) break;
          await pause(waitMs);
          rounds += 1;
          for (const pull of await inBatches(unknown, async ({ number }) =>
            readPull(token, project.slug, number),
          )) {
            latest.set(pull.number, pull);
          }
        }
        const entries = listed.map(({ pull, author: by }) => ({
          pull: latest.get(pull.number) ?? pull,
          author: by,
        }));
        const open = entries.filter(({ pull }) => pull.state === 'open');
        const conflicting = open.filter(({ pull }) => pull.mergeable === false);
        const stillUnknown = open.filter(({ pull }) => isUnknown(pull));
        const cut = matching.length - shown.length;
        return [
          `${shown.length} pull ${shown.length === 1 ? 'request' : 'requests'} (${state}${base === undefined ? '' : `, into ${fence(base)}`}${author === undefined ? '' : `, by ${fence(author)}`}), most recently updated first.`,
          ...(open.length === 0
            ? []
            : [
                `Of ${open.length} open: ${conflicting.length} conflict${conflicting.length === 0 ? '' : ` (${conflicting.map(({ pull }) => `#${pull.number}`).join(', ')})`}, ${open.length - conflicting.length - stillUnknown.length} do not, ${stillUnknown.length} unknown.`,
              ]),
          ...(stillUnknown.length === 0
            ? []
            : [
                `Unknown: GitHub had not worked out whether ${stillUnknown.map(({ pull }) => `#${pull.number}`).join(', ')} merge${stillUnknown.length === 1 ? 's' : ''}, after ${rounds + 1} reads over ${Math.round(UNKNOWN_RETRY_WAITS_MS.slice(0, rounds).reduce((sum, waitMs) => sum + waitMs, 0) / 1000)} seconds; ask again shortly.`,
              ]),
          ...(cut > 0
            ? [
                `${cut} more matched and are not shown (at most ${MAX_LISTED} are): narrow it with base or author.`,
              ]
            : []),
          ...(page.more
            ? [
                `GitHub's list was read only to its first ${page.items.length} pull requests, so older ones may match and are not here.`,
              ]
            : []),
          ...entries.map((entry) => listLine(entry, fence)),
        ].join('\n');
      }),

    prDiff: async ({ number, paths = [] }) =>
      guarded('mcp__hub__pr_diff', async (fence) => {
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const wanted = paths.map(checkPath);
        const pull = await readPull(token, project.slug, number);
        const { items, more } = await githubApi.list<ChangedFile>(
          token,
          `/repos/${project.slug}/pulls/${number}/files?per_page=100`,
        );
        const files = items.filter(
          (file) =>
            wanted.length === 0 ||
            wanted.some((path) => file.filename === path || file.filename.startsWith(`${path}/`)),
        );
        if (files.length === 0) {
          return `Pull request ${pullLine(pull, fence)}\n${wanted.length === 0 ? 'It changes no files.' : 'No changed file is under the paths you named.'}`;
        }
        const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
        const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
        const summary = files
          .slice(0, SUMMARY_FILES)
          .map(
            (file) =>
              `  ${file.status ?? 'changed'} +${file.additions ?? 0} -${file.deletions ?? 0} ${fence(file.filename)}${file.previous_filename === undefined ? '' : ` (was ${fence(file.previous_filename)})`}`,
          );
        const head = [
          `Pull request ${pullLine(pull, fence)}`,
          `${files.length} changed ${files.length === 1 ? 'file' : 'files'}, +${additions} -${deletions}${wanted.length === 0 ? '' : ` (under the paths you named)`}:`,
          ...summary,
          ...(files.length > SUMMARY_FILES
            ? [`  and ${files.length - SUMMARY_FILES} more files not listed here`]
            : []),
          ...(more
            ? [
                'GitHub holds at most 3,000 files of a pull request: the files past the ones read are not here.',
              ]
            : []),
        ].join('\n');
        let used = head.length + DIFF_RESERVE;
        const sections: Array<string> = [];
        let cutAt: number | null = null;
        for (const [at, file] of files.entries()) {
          const section =
            file.patch === undefined
              ? `diff ${fence(file.filename)}: no patch from GitHub (a binary or too large file, or a pure rename)`
              : `diff ${fence(file.filename)}\n${fence(file.patch)}`;
          if (used + section.length > OUTPUT_CAP) {
            cutAt = at;
            break;
          }
          used += section.length + 1;
          sections.push(section);
        }
        return [
          head,
          ...sections,
          ...(cutAt === null
            ? []
            : [
                `[cut off: the diff was longer than ${OUTPUT_CAP} bytes; ${files.length - cutAt} of ${files.length} files are not shown; name paths to see the rest]`,
              ]),
        ].join('\n');
      }),
  };
};
