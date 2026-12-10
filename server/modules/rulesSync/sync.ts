import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Rule from '../../database/models/Rules';
import RuleSyncFile from '../../database/models/RuleSyncFile';
import type { RuleSyncFileAttributes } from '../../database/models/RuleSyncFile';
import RuleSyncProject from '../../database/models/RuleSyncProject';
import type { FileChange } from '../git/hubRepo';
import { REMOTE_HEAD } from '../git/hubRepo';
import { repoGit } from '../git/repoGit';
import { hasPath } from '../git/repoGitRun';
import { deleteRule, saveRule, updateRule } from '../library/rules';
import { shownText } from '../worktrees/errors';
import { repoPath } from '../worktrees/paths';
import { unpublishedDefault } from '../worktrees/project';
import type { RepoProject } from '../worktrees/project';
import { cardAnswer, closeCard, conflictCard, fileCard, unimportableCard } from './conflicts';
import { recordFailedPass, recordPassError, recordSucceededPass } from './passOutcome';
import type { PassFailure } from './passOutcome';
import { commitToDefault, openSyncBranch, publishToGithub, publishToHubRepo } from './publish';
import type { OpenBranch, SyncBase } from './publish';
import { isOwnerFix, ownerFixText } from './ownerFix';
import { readRuleFiles, RulesFolderTooBig } from './repoFiles';
import type { RepoRuleFile } from './repoFiles';
import { formatterFor, repositoryLabel } from './repoFormat';
import type { RuleFormatter } from './repoFormat';
import { canonRuleFile, freeRulePath, renderRuleFile } from './ruleFile';
import type { RuleFileFields } from './ruleFile';
import { threeWay } from './threeWay';
import type { Outcome } from './threeWay';

/*
 * One sync pass of a project's rules with its repository's `.claude/rules/` (card #463): import,
 * then export, under the project's lock (worktrees/lock.ts; the caller holds it). It runs after
 * every fetch or refresh of the project (worktrees/shared.ts refreshShared) and, in the background,
 * after a project rule is written (trigger.ts). It is idempotent: a pass that fails part way is
 * simply run again, and a pass with nothing to do reads git and the database and writes nothing.
 *
 * Per path (a rule's file, `.claude/rules/<slug>.md`, whose path is the rule's identity once synced)
 * three canonical texts are compared (threeWay.ts): the file the hub would write now (H), the file at
 * the default branch tip (F), and what the two last agreed on (L, ruleSyncFiles.syncedText). A change
 * only the repository made is imported into the hub; a change only the hub made is exported; a
 * change on both sides is a conflict the owner decides on an Inbox card (conflicts.ts). Deletions
 * are imported before creations, so a renamed file's old rule frees its name for the new one.
 *
 * Export builds the files the repository should have, from the hub's rules, and writes only the
 * paths where that differs from what the repository has (compared canonically, so a rule file with
 * no frontmatter is never rewritten): onto the open rules-sync branch while its pull request is
 * open, else onto a new branch (publish.ts). L moves only when the default branch holds the content:
 * never when a pull request is sent, or the next import would take the old file back into the hub.
 * A project with no GitHub repository sends them the same way, to a branch of the hub repository and
 * a request to merge it, the one every merge into the base branch is: it runs at once when the
 * project's merge switch is off (L then moves at once, where the default branch has the content),
 * else it waits in the owner's Inbox, and L moves in the first pass after the owner approves it.
 * A path with an open conflict or an unimportable file is left as the default branch has it, except
 * an unimportable file the owner fixed on its card (unimportable.ts, ownerFix.ts): the hub has its
 * rule, and the fixed file is sent until the default branch holds it.
 */

const passScope = new AsyncLocalStorage<true>();

// Whether the caller is inside a pass: a write the pass itself makes asks for no new pass.
export const insideSyncPass = (): boolean => passScope.getStore() === true;

// Runs `work` as part of a pass: a project rule it writes asks for no pass of its own (the owner's
// fix of an unimportable file, unimportable.ts, imports its rule this way and then runs the pass).
export const withinSyncPass = async <T>(work: () => Promise<T>): Promise<T> =>
  passScope.run(true, work);

interface PathState {
  path: string;
  record: RuleSyncFile | null;
  // the project's rule at the path now
  rule: Rule | null;
  // the file at the default branch tip
  file: RepoRuleFile | null;
  // why the file cannot be imported; null when it can, or there is none
  invalid: string | null;
  canon: { text: string; fields: RuleFileFields } | null;
  hub: string | null;
}

interface Pass {
  project: RepoProject;
  userId: number;
  projectId: number;
  base: SyncBase;
  files: Map<string, RepoRuleFile>;
  // the project's Prettier as of the default branch tip (repoFormat.ts)
  format: RuleFormatter;
  // set by a failure the pass catches and goes on from, so the pass is counted as failed
  failure: PassFailure | null;
}

const NO_CONFLICT = {
  conflictKind: null,
  conflictTaskId: null,
  conflictHubText: null,
  conflictFileText: null,
  conflictWithdrawn: false,
} as const;

const rawOf = (file: RepoRuleFile | null): string | null =>
  file === null || 'unreadable' in file ? null : file.text;

// The agreed text in today's canonical form: a record written before the file format changed (the
// YAML quoting, the project's Prettier) holds the old form, which would read every synced path as
// changed on both sides.
const lastOf = async (pass: Pass, state: PathState): Promise<string | null> => {
  const agreed = state.record?.syncedText;
  return agreed === undefined || agreed === null ? null : canonOf(pass, agreed, state.path);
};

const saveRecord = async (
  pass: Pass,
  state: PathState,
  patch: Partial<RuleSyncFileAttributes>,
  transaction?: Transaction,
): Promise<void> => {
  const options = transaction === undefined ? {} : { transaction };
  if (state.record === null) {
    state.record = await RuleSyncFile.create(
      { userId: pass.userId, projectId: pass.projectId, path: state.path, ...patch },
      options,
    );
  } else {
    await state.record.update(patch, options);
  }
};

// The file the hub writes for a rule, in canonical form.
export const hubTextOf = async (
  rule: Rule,
  path: string,
  format: RuleFormatter,
): Promise<string> => {
  const rendered = renderRuleFile(rule);
  const canon = await canonRuleFile(rendered, path, format);
  return canon.ok ? canon.text : rendered;
};

// The default branch the pass judges: its name and tip in the hub's repository; null when there is none.
export const baseOf = async (project: RepoProject): Promise<SyncBase | null> => {
  const repoDir = repoPath(project.id);
  if (!(await hasPath(join(repoDir, 'HEAD')))) return null;
  const held = await unpublishedDefault(project);
  if (project.github !== null && held === null) {
    const [branch, tip] = await Promise.all([
      repoGit.remoteDefault(repoDir),
      repoGit.tipOf(repoDir, REMOTE_HEAD),
    ]);
    return branch === null || tip === null ? null : { branch, tip, onGithub: true };
  }
  const branch = held?.branch ?? (await repoGit.localDefault(repoDir));
  if (branch === null) return null;
  const tip = await repoGit.tipOf(repoDir, `refs/heads/${branch}`);
  return tip === null ? null : { branch, tip, onGithub: false };
};

// The path states: every record, every file at the default tip, and a new path for each project rule
// no record names (its record is made here, so the path is kept once chosen).
const statesOf = async (
  pass: Pass,
  records: Array<RuleSyncFile>,
  rules: Array<Rule>,
): Promise<Array<PathState>> => {
  const ruleById = new Map(rules.map((rule) => [rule.id, rule]));
  const states = new Map<string, PathState>();
  const stateAt = (path: string): PathState => {
    const existing = states.get(path);
    if (existing !== undefined) return existing;
    const made: PathState = {
      path,
      record: null,
      rule: null,
      file: pass.files.get(path) ?? null,
      invalid: null,
      canon: null,
      hub: null,
    };
    states.set(path, made);
    return made;
  };
  const named = new Set<number>();
  for (const record of records) {
    const state = stateAt(record.path);
    state.record = record;
    state.rule = record.ruleId === null ? null : (ruleById.get(record.ruleId) ?? null);
    if (state.rule !== null) named.add(state.rule.id);
  }
  // a rule with no path yet: its file's name, free of every path a record or a new rule has; a
  // file already there with no record is paired with it by the three-way table
  const taken = new Set(records.map((record) => record.path));
  for (const rule of [...rules].sort((a, b) => a.id - b.id)) {
    if (named.has(rule.id)) continue;
    const path = freeRulePath(rule.name, taken);
    taken.add(path);
    const state = stateAt(path);
    state.rule = rule;
    await saveRecord(pass, state, { ruleId: rule.id });
  }
  for (const path of pass.files.keys()) stateAt(path);
  for (const state of states.values()) {
    if (state.file !== null) {
      if ('unreadable' in state.file) state.invalid = state.file.unreadable;
      else {
        const canon = await canonRuleFile(state.file.text, state.path, pass.format);
        if (canon.ok) state.canon = canon;
        else state.invalid = canon.reason;
      }
    }
    state.hub = state.rule === null ? null : await hubTextOf(state.rule, state.path, pass.format);
  }
  return [...states.values()].sort((a, b) => a.path.localeCompare(b.path));
};

type Act = 'none' | 'import' | 'adopt' | 'drop';

interface Resolution {
  act: Act;
  // the path is left as the default branch has it
  hold: boolean;
}

// What each outcome but a conflict does with the path (export is done by the export half of the pass).
const RESOLUTION_OF: Record<Exclude<Outcome, 'conflict'>, Resolution> = {
  drop: { act: 'drop', hold: false },
  import: { act: 'import', hold: false },
  adopt: { act: 'adopt', hold: false },
  idle: { act: 'none', hold: false },
  export: { act: 'none', hold: false },
};

// Ends the path's open question: its card is closed (done once the owner decided, cancelled when
// nothing is waiting on an answer any more) and the record forgets it.
const retireCard = async (pass: Pass, state: PathState, why: string): Promise<void> => {
  const { record } = state;
  if (record === null || record.conflictKind === null) return;
  const answer = await cardAnswer(pass.userId, record.conflictTaskId);
  if (answer.state === 'waiting') {
    await closeCard(pass.userId, record.conflictTaskId, why, 'cancelled');
  } else if (answer.state !== 'withdrawn') {
    await closeCard(
      pass.userId,
      record.conflictTaskId,
      'The sync took the owner’s answer in',
      'done',
    );
  }
  await saveRecord(pass, state, NO_CONFLICT);
};

interface Question {
  kind: 'conflict' | 'unimportable';
  // the texts the question is about: the same texts are not asked twice
  shown: { hub: string | null; file: string | null };
  card: { title: string; notes: string; reason: string };
}

// Files a question's card unless the record already holds it for these texts.
const askOwner = async (
  pass: Pass,
  state: PathState,
  { kind, shown, card }: Question,
): Promise<void> => {
  const { record } = state;
  const sameQuestion =
    record?.conflictKind === kind &&
    record.conflictHubText === shown.hub &&
    record.conflictFileText === shown.file;
  if (sameQuestion) {
    // an unimportable file's card, once answered, is closed and not asked again for these texts
    if (kind === 'unimportable' && !record.conflictWithdrawn) {
      const answer = await cardAnswer(pass.userId, record.conflictTaskId);
      if (answer.state === 'approved' || answer.state === 'rejected') {
        await closeCard(pass.userId, record.conflictTaskId, 'Closed by the owner', 'done');
      }
      if (answer.state !== 'waiting') await saveRecord(pass, state, { conflictWithdrawn: true });
    }
    return;
  }
  await retireCard(pass, state, 'The question changed; a new card replaces this one');
  const taskId = await fileCard(pass.userId, pass.projectId, card);
  await saveRecord(pass, state, {
    conflictKind: kind,
    conflictTaskId: taskId,
    conflictHubText: shown.hub,
    conflictFileText: shown.file,
    conflictWithdrawn: false,
  });
};

const askUnimportable = async (pass: Pass, state: PathState, why: string): Promise<void> => {
  const fileText = rawOf(state.file);
  await askOwner(pass, state, {
    kind: 'unimportable',
    shown: { hub: null, file: fileText ?? why },
    card: unimportableCard({ path: state.path, why, fileText }),
  });
};

const labelOf = (state: PathState): string => state.rule?.name ?? state.path;

// Where the path's open conflict card leaves it: a resolution when the owner has not answered (or
// answered Reject), else the outcome to go on with, recomputed once an Approve is taken in.
const settleConflictCard = async (
  pass: Pass,
  state: PathState,
  outcome: Outcome,
): Promise<{ resolution: Resolution } | { outcome: Outcome }> => {
  const { record } = state;
  const fileText = state.canon?.text ?? null;
  if (record === null) return { outcome };
  if (outcome !== 'conflict') {
    await retireCard(pass, state, 'The hub and the repository no longer differ on this');
    return { outcome };
  }
  if (record.conflictHubText !== state.hub || record.conflictFileText !== fileText) {
    // the texts moved on since the owner was asked: whatever they answered was about others
    await retireCard(pass, state, 'The rule changed since this was asked; a new card replaces it');
    return { outcome };
  }
  if (record.conflictWithdrawn) return { resolution: { act: 'none', hold: true } };
  const answer = await cardAnswer(pass.userId, record.conflictTaskId);
  if (answer.state === 'waiting') return { resolution: { act: 'none', hold: true } };
  if (answer.state === 'withdrawn') {
    await saveRecord(pass, state, { conflictWithdrawn: true });
    return { resolution: { act: 'none', hold: true } };
  }
  await retireCard(pass, state, 'Decided');
  if (answer.state === 'rejected') return { resolution: { act: 'import', hold: false } };
  // approved: the repository's text counts as agreed, so the hub's version is what differs
  await saveRecord(pass, state, { syncedText: fileText });
  return { outcome: threeWay({ hub: state.hub, file: fileText, last: fileText }) };
};

/*
 * A file whose rule the hub deleted before any pass saw the file on the default branch. Its record
 * outlives the rule (ruleSyncFiles_rule_fkey sets ruleId to null) with no agreed text, so the three-way
 * table reads the file as new in the repository and would import it as a new rule. A record that is
 * left after a pass always names a rule, an agreed text or an open question (tidyRecords), so one with
 * none of the three is a deleted rule's: the file is removed instead. An unimportable file's record
 * has an open question, and is imported once the file can be.
 */
const hubDeletedRule = (state: PathState): boolean =>
  state.record !== null &&
  state.rule === null &&
  state.record.ruleId === null &&
  state.record.syncedText === null &&
  state.record.conflictKind === null;

/*
 * What to do with one path this pass: the three-way outcome, with the owner's open question about
 * the path settled first. O(1) database reads per path with a question, none for the rest.
 */
const resolve = async (pass: Pass, state: PathState): Promise<Resolution> => {
  // the owner's fix of this very file is waiting for the default branch: send it, ask nothing (a file
  // refused for its name alone reads fine, so this comes before the file's validity)
  if (ownerFixText(state.record, state.rule, rawOf(state.file)) !== null) {
    return { act: 'none', hold: false };
  }
  // a fix the default branch has taken in (or a file that moved on since) is the path as any other
  if (isOwnerFix(state.record)) await saveRecord(pass, state, NO_CONFLICT);
  if (state.invalid !== null) {
    await askUnimportable(pass, state, state.invalid);
    return { act: 'none', hold: true };
  }
  const fileText = state.canon?.text ?? null;
  let outcome = threeWay({ hub: state.hub, file: fileText, last: await lastOf(pass, state) });
  const { record } = state;
  if (outcome === 'import' && hubDeletedRule(state)) outcome = 'export';
  if (record?.conflictKind === 'unimportable' && state.file === null) {
    await retireCard(pass, state, 'The file is gone');
  }
  if (record?.conflictKind === 'conflict') {
    const settled = await settleConflictCard(pass, state, outcome);
    if ('resolution' in settled) return settled.resolution;
    ({ outcome } = settled);
  }
  if (outcome !== 'conflict') return RESOLUTION_OF[outcome];
  const card = conflictCard({
    path: state.path,
    label: labelOf(state),
    hubText: state.hub,
    fileText,
    defaultBranch: pass.base.branch,
  });
  await askOwner(pass, state, {
    kind: 'conflict',
    shown: { hub: state.hub, file: fileText },
    card,
  });
  return { act: 'none', hold: true };
};

// Takes the file's rule into the hub (a null file deletes the hub's rule). Answers why not. The
// rule's write and the record naming it commit together: a rule saved with no record naming it
// would be given a second path, and a second file, at the next pass.
const importFile = async (pass: Pass, state: PathState): Promise<string | null> => {
  const recordBefore = state.record;
  try {
    await passScope.run(true, async () => {
      await sequelize.transaction(async (transaction) => {
        if (state.canon === null) {
          if (state.rule !== null) await deleteRule(pass.userId, state.rule.id, transaction);
          await saveRecord(pass, state, { ruleId: null, syncedText: null }, transaction);
          return;
        }
        const input = { ...state.canon.fields, roleIds: [], projectId: pass.projectId };
        const saved =
          state.rule === null
            ? await saveRule(pass.userId, input, transaction)
            : await updateRule(pass.userId, state.rule.id, input, transaction);
        await saveRecord(
          pass,
          state,
          { ruleId: saved.id, syncedText: state.canon.text },
          transaction,
        );
      });
    });
    return null;
  } catch (error) {
    // a record made inside the rolled-back transaction does not exist
    state.record = recordBefore;
    const why = shownText(error) ?? (error instanceof Error ? error.message : 'unknown error');
    return why;
  }
};

interface Wanted {
  // the text the repository should have at the path; null: no file
  text: string | null;
  hold: boolean;
}

// Whether two file texts are the same file: canonically when both read, else byte for byte.
const sameFile = async (
  a: string | null,
  b: string | null,
  path: string,
  format: RuleFormatter,
): Promise<boolean> => {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const [canonA, canonB] = [
    await canonRuleFile(a, path, format),
    await canonRuleFile(b, path, format),
  ];
  return canonA.ok && canonB.ok && canonA.text === canonB.text;
};

// The text as `format` leaves it, for a text the default branch's formatter already did (the same
// text when the open branch has the same configuration).
const formattedFor = async (
  text: string | null,
  path: string,
  format: RuleFormatter,
): Promise<string | null> => (text === null ? null : format(text, path));

// The files to write so the repository holds what `wanted` says, judged against `basis` (the open
// branch's files, or the default branch's); a path to leave as the default branch has it is
// restored to that when the basis differs.
const changesFor = async (
  wanted: Map<string, Wanted>,
  basis: Map<string, RepoRuleFile>,
  base: Map<string, RepoRuleFile>,
  format: RuleFormatter,
): Promise<Array<FileChange>> => {
  const changes: Array<FileChange> = [];
  for (const [path, want] of wanted) {
    const have = rawOf(basis.get(path) ?? null);
    if (want.hold) {
      const baseText = rawOf(base.get(path) ?? null);
      if (have !== baseText) changes.push({ path, text: baseText });
      continue;
    }
    if (await sameFile(have, want.text, path, format)) continue;
    // writing back what the default branch holds keeps its exact bytes
    const baseText = rawOf(base.get(path) ?? null);
    const keepsBaseBytes = baseText !== null && (await sameFile(baseText, want.text, path, format));
    changes.push({
      path,
      text: keepsBaseBytes ? baseText : await formattedFor(want.text, path, format),
    });
  }
  return changes;
};

// The default branch's rule files, or null (said in the log) when the folder is too big to read.
const readFilesOrSkip = async (
  projectId: number,
  repoDir: string,
  tip: string,
): Promise<Map<string, RepoRuleFile> | null> => {
  try {
    return await readRuleFiles(repoDir, tip);
  } catch (error) {
    if (!(error instanceof RulesFolderTooBig)) throw error;
    console.warn(`Rules sync of project ${projectId} skipped: ${error.message}`);
    return null;
  }
};

/*
 * Runs one pass for a project; its caller holds the project's lock. Never throws: what goes wrong
 * is logged, counted (passOutcome.ts) and the next pass runs again. Answers true when it moved the
 * project's default branch (a merge that ran at once, or a project whose default branch is not
 * published yet), so the caller moves the shared folder.
 */
export const syncProjectRules = async (project: RepoProject): Promise<boolean> => {
  if (insideSyncPass()) return false;
  try {
    const { moved, failure } = await run(project);
    if (failure === null) {
      await recordSucceededPass(project.userId, project.id);
    } else {
      await recordFailedPass(project.userId, project.id, failure);
    }
    return moved;
  } catch (error) {
    await recordPassError(project, error);
    return false;
  }
};

interface PassResult {
  moved: boolean;
  failure: PassFailure | null;
}

const NOTHING_DONE: PassResult = { moved: false, failure: null };

const run = async (project: RepoProject): Promise<PassResult> => {
  if (!project.hubCheckout) {
    console.warn(
      `Rules sync of project ${project.id} skipped: its folder is not the hub's checkout`,
    );
    return NOTHING_DONE;
  }
  const base = await baseOf(project);
  if (base === null) {
    console.warn(`Rules sync of project ${project.id} skipped: it has no default branch yet`);
    return NOTHING_DONE;
  }
  const repoDir = repoPath(project.id);
  const { userId } = project;
  const [records, rules, storedBranch] = await Promise.all([
    RuleSyncFile.findAll({ where: { projectId: project.id, userId } }),
    Rule.findAll({ where: { projectId: project.id, userId } }),
    RuleSyncProject.findByPk(project.id),
  ]);
  const files = await readFilesOrSkip(project.id, repoDir, base.tip);
  if (files === null) return NOTHING_DONE;
  if (records.length === 0 && rules.length === 0 && files.size === 0 && storedBranch === null) {
    return NOTHING_DONE;
  }
  const format = await formatterFor(repoDir, base.tip, repositoryLabel(project));
  const pass: Pass = { project, userId, projectId: project.id, base, files, format, failure: null };
  const moved = await passScope.run(true, async () => exchange(pass, records, rules));
  return { moved, failure: pass.failure };
};

const exchange = async (
  pass: Pass,
  records: Array<RuleSyncFile>,
  rules: Array<Rule>,
): Promise<boolean> => {
  const states = await statesOf(pass, records, rules);
  const resolved = new Map<string, Resolution>();
  for (const state of states) resolved.set(state.path, await resolve(pass, state));

  // imports: deletions first, so a name is free for the file that takes it
  const imports = states.filter((state) => resolved.get(state.path)?.act === 'import');
  const ordered = [
    ...imports.filter((state) => state.canon === null),
    ...imports.filter((state) => state.canon !== null),
  ];
  for (const state of ordered) {
    const why = await importFile(pass, state);
    if (why === null) {
      if (state.record?.conflictKind === 'unimportable') await retireCard(pass, state, 'Imported');
      continue;
    }
    console.warn(`Rules sync of project ${pass.projectId} cannot import ${state.path}: ${why}`);
    await askUnimportable(pass, state, why);
    resolved.set(state.path, { act: 'none', hold: true });
  }
  for (const state of states) {
    const { act } = resolved.get(state.path) ?? { act: 'none' };
    if (act === 'adopt') await saveRecord(pass, state, { syncedText: state.canon?.text ?? null });
  }

  // what the repository should hold now
  const wanted = new Map<string, Wanted>();
  for (const state of states) {
    const resolution = resolved.get(state.path) ?? { act: 'none', hold: false };
    if (resolution.hold) {
      wanted.set(state.path, { text: null, hold: true });
    } else if (resolution.act === 'import' || resolution.act === 'adopt') {
      wanted.set(state.path, { text: state.canon?.text ?? null, hold: false });
    } else {
      const fixed = ownerFixText(state.record, state.rule, rawOf(state.file));
      // the owner's fixed file is what the fix wrote (only the fixed fields changed), as the
      // project's Prettier leaves it
      const text = fixed === null ? state.hub : await pass.format(fixed, state.path);
      wanted.set(state.path, { text, hold: false });
    }
  }
  const sent = await exportChanges(pass, wanted);

  await tidyRecords(pass, states, resolved);
  return sent;
};

// A record whose rule is gone from the project forgets it, and one with nothing left to remember
// (no rule, no agreed text, no open question) is removed. Read again: the export may have moved texts.
const tidyRecords = async (
  pass: Pass,
  states: Array<PathState>,
  resolved: Map<string, Resolution>,
): Promise<void> => {
  const stateAt = new Map(states.map((state) => [state.path, state]));
  const records = await RuleSyncFile.findAll({ where: { projectId: pass.projectId } });
  for (const record of records) {
    const state = stateAt.get(record.path);
    const imported = resolved.get(record.path)?.act === 'import';
    let { ruleId } = record;
    if (ruleId !== null && state !== undefined && state.rule === null && !imported) {
      await record.update({ ruleId: null });
      ruleId = null;
    }
    if (ruleId === null && record.syncedText === null && record.conflictKind === null) {
      await record.destroy();
    }
  }
};

// Counts the pass as failed (passOutcome.ts); `report`: the owner is told if the next pass fails too.
const noteFailure = (pass: Pass, why: string, report: boolean): false => {
  pass.failure = { why, report };
  return false;
};

// A request that waits, or that deferred, changes no default branch: L moves in the first pass that
// finds the content there. True when the merge ran at once.
const sendToHubRepo = async (
  pass: Pass,
  open: OpenBranch | null,
  changes: Array<FileChange>,
): Promise<boolean> => {
  const requested = await publishToHubRepo(pass.project, pass.base, open, changes);
  if (requested === 'deferred') {
    return noteFailure(pass, 'the rules-sync branch moved while the changes were sent', false);
  }
  if (requested !== 'merged') return false;
  await agreeOnLanded(pass, changes);
  return true;
};

// Sends what differs (publish.ts); true when the default branch itself moved.
const exportChanges = async (pass: Pass, wanted: Map<string, Wanted>): Promise<boolean> => {
  const { project, base } = pass;
  const repoDir = repoPath(pass.projectId);
  let open: OpenBranch | null = null;
  let basis = pass.files;
  // the changes wait on a branch: GitHub's pull request, or the merge request of a project with no
  // GitHub repository
  const onBranch = base.onGithub || project.github === null;
  if (onBranch) {
    try {
      open = await openSyncBranch(project, base);
    } catch (error) {
      console.warn(
        `Rules sync of project ${pass.projectId} cannot read its open branch (${shownText(error) ?? 'unexpected error'})`,
      );
      return noteFailure(pass, shownText(error) ?? 'unexpected error', false);
    }
    if (open !== null) basis = await readRuleFiles(repoDir, open.tip);
    // a file only the open branch holds, which nothing wants, is removed
    for (const path of basis.keys()) {
      if (!wanted.has(path)) wanted.set(path, { text: null, hold: false });
    }
  }
  // the commit the files are written on decides how they are formatted
  const writeFormat =
    open === null ? pass.format : await formatterFor(repoDir, open.tip, repositoryLabel(project));
  const changes = await changesFor(wanted, basis, pass.files, writeFormat);
  if (changes.length === 0) return false;
  try {
    if (base.onGithub) {
      await publishToGithub(project, base, open, changes);
      return false;
    }
    if (project.github === null) {
      return await sendToHubRepo(pass, open, changes);
    }
    if (!(await commitToDefault(project, base, changes))) {
      console.warn(
        `Rules sync of project ${pass.projectId}: the default branch moved; retrying next pass`,
      );
      return noteFailure(pass, 'the default branch moved while the changes were sent', false);
    }
  } catch (error) {
    console.warn(
      `Rules sync of project ${pass.projectId} could not send its changes (${shownText(error) ?? 'unexpected error'})`,
    );
    if (shownText(error) === null) console.error(error);
    return noteFailure(pass, shownText(error) ?? 'unexpected error', true);
  }
  // the default branch now holds them: agreed
  for (const { path, text } of changes) await agree(pass, path, text);
  return true;
};

const agree = async (pass: Pass, path: string, text: string | null): Promise<void> => {
  const record = await RuleSyncFile.findOne({ where: { projectId: pass.projectId, path } });
  if (record !== null) {
    await record.update({ syncedText: text === null ? null : await canonOf(pass, text, path) });
  }
};

// After a merge that ran at once: the changes the default branch holds as sent are agreed. A merge
// commit can have combined them with the default branch's own edits, which are not what was sent and
// are agreed by the next pass, as an approved request's are.
const agreeOnLanded = async (pass: Pass, changes: Array<FileChange>): Promise<void> => {
  const repoDir = repoPath(pass.projectId);
  const tip = await repoGit.tipOf(repoDir, `refs/heads/${pass.base.branch}`);
  if (tip === null) return;
  const landed = await readFilesOrSkip(pass.projectId, repoDir, tip);
  if (landed === null) return;
  for (const { path, text } of changes) {
    if (await sameFile(rawOf(landed.get(path) ?? null), text, path, pass.format)) {
      await agree(pass, path, text);
    }
  }
};

const canonOf = async (pass: Pass, text: string, path: string): Promise<string> => {
  const canon = await canonRuleFile(text, path, pass.format);
  return canon.ok ? canon.text : text;
};
