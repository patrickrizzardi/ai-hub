import { entryAt, readBlob, treeEntries } from '../git/repoRead';
import { RULES_FOLDER, isRulePath } from './ruleFile';

/*
 * The rule files of one commit of a project's hub repository: every `.claude/rules/**.md` blob,
 * read through git objects (git/repoRead.ts) and never from a folder an agent could have written. A
 * symlink or a submodule at such a path is not a file of the sync's and is left out; a blob too big
 * or not text is listed as unreadable, so the sync can say so instead of treating it as missing.
 */

export type RepoRuleFile = { text: string } | { unreadable: string };

// The most files and folder levels read; past either the sync refuses to judge (RulesFolderTooBig).
const MAX_FILES = 500;
const MAX_DEPTH = 8;

export class RulesFolderTooBig extends Error {
  override readonly name = 'RulesFolderTooBig';
}

const FILE_MODES: ReadonlyArray<string> = ['100644', '100755'];

const decoder = new TextDecoder('utf-8', { fatal: true });

// The file in blob `oid`: its text, or why it is not text the sync reads.
const readRuleBlob = async (repoDir: string, oid: string): Promise<RepoRuleFile> => {
  const { bytes, truncated } = await readBlob(repoDir, oid);
  if (truncated) return { unreadable: 'the file is larger than the hub reads' };
  try {
    return { text: decoder.decode(bytes) };
  } catch {
    return { unreadable: 'the file is not UTF-8 text' };
  }
};

/*
 * The one rule file at `path` of commit `sha`, read as readRuleFiles reads each: null when the commit
 * has no file there (a folder, a symlink or a submodule is none). O(1) git reads.
 */
export const readRuleFileAt = async (
  repoDir: string,
  sha: string,
  path: string,
): Promise<RepoRuleFile | null> => {
  if (!isRulePath(path)) return null;
  const entry = await entryAt(repoDir, sha, path);
  if (entry?.type !== 'blob' || !FILE_MODES.includes(entry.mode)) return null;
  return readRuleBlob(repoDir, entry.oid);
};

/*
 * path -> file, for every markdown file under .claude/rules at commit `sha`. O(files) git reads.
 * Throws RulesFolderTooBig past MAX_FILES files or MAX_DEPTH levels, or when a folder listing was
 * cut short: a partial list would read the missing files as deleted.
 */
export const readRuleFiles = async (
  repoDir: string,
  sha: string,
): Promise<Map<string, RepoRuleFile>> => {
  const found = new Map<string, RepoRuleFile>();
  const folder = await entryAt(repoDir, sha, RULES_FOLDER);
  if (folder?.type !== 'tree') return found;
  const walk = async (oid: string, prefix: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw new RulesFolderTooBig(`${RULES_FOLDER} is nested too deep`);
    const { entries, complete } = await treeEntries(repoDir, oid);
    if (!complete) throw new RulesFolderTooBig(`${prefix} has too many entries to read`);
    for (const entry of entries) {
      const path = `${prefix}/${entry.name}`;
      if (entry.type === 'tree') {
        await walk(entry.oid, path, depth + 1);
        continue;
      }
      if (entry.type !== 'blob' || !FILE_MODES.includes(entry.mode) || !isRulePath(path)) continue;
      if (found.size >= MAX_FILES) {
        throw new RulesFolderTooBig(`${RULES_FOLDER} holds more than ${MAX_FILES} rule files`);
      }
      found.set(path, await readRuleBlob(repoDir, entry.oid));
    }
  };
  await walk(folder.oid, RULES_FOLDER, 0);
  return found;
};
