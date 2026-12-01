import { Op } from 'sequelize';
import * as v from 'valibot';
import Project from '../../database/models/Project';
import Rule from '../../database/models/Rules';
import RuleSyncFile from '../../database/models/RuleSyncFile';
import RuleSyncProject from '../../database/models/RuleSyncProject';
import Task from '../../database/models/Task';
import {
  UnimportableFieldsInputSchema,
  RULE_DESCRIPTION_MAX,
  RULE_NAME_MAX,
} from '../../../shared/validation/RuleSync';
import type {
  RuleFilePublished,
  UnimportableCheck,
  UnimportableDismissResult,
  UnimportableFixResult,
  UnimportableRuleCard,
  UnimportableRuleCards,
} from '../../../shared/validation/RuleSync';
import { closeFiled } from '../board/moves';
import { viewOfTask } from '../board/views';
import { inBoardTransaction } from '../board/write';
import { repoGit } from '../git/repoGit';
import { LibraryError } from '../library/errors';
import { saveRule, updateRule } from '../library/rules';
import { withProjectLock } from '../worktrees/lock';
import { repoPath } from '../worktrees/paths';
import { repoProjectFrom } from '../worktrees/project';
import type { RepoProject } from '../worktrees/project';
import { RuleSyncError } from './errors';
import { ownerFixPatch } from './ownerFix';
import { readRuleFileAt } from './repoFiles';
import type { RepoRuleFile } from './repoFiles';
import { RuleFormatError, formatterFor, repositoryLabel } from './repoFormat';
import { canonRuleFile } from './ruleFile';
import { diagnoseRuleFile, isFixable, unreadableFile } from './ruleDiagnosis';
import type { Diagnosis, FieldPatch } from './ruleDiagnosis';
import { baseOf, withinSyncPass } from './sync';
import type { SyncBase } from './publish';
import { syncProjectNow } from './trigger';

/*
 * The owner's answers to an unimportable-file card (conflicts.ts unimportableCard; card #519): say
 * what is wrong with the file (the card's problems), fix a field on the card (the fix rewrites the
 * file's fields in the repository through the rules sync's own publish and imports the rule), or
 * dismiss the card. Routes and shapes: shared/validation/RuleSync.ts. Each answer runs under the
 * project's lock, like a sync pass.
 *
 * A fix: the file at the default branch is rewritten (ruleFile.ts rewriteRuleFields: only the fields
 * sent change), judged as the library would judge the rule (ruleDiagnosis.ts), the rule is saved
 * (or updated, when the project's rule already has this path) and the path's sync record remembers
 * the fix (ownerFix.ts) in one transaction with the card's close; then a sync pass runs, which sends
 * the fixed file the way it sends every hub change (publish.ts: a `hub/rules-sync-*` branch and pull
 * request on GitHub). Nothing is cut: a description over the limit is refused.
 */

interface OpenedCard {
  record: RuleSyncFile;
  task: Task;
}

const notACard = (): RuleSyncError =>
  new RuleSyncError('No such rule-file card', 'notFound', 'notUnimportableCard');

const cardClosed = (): RuleSyncError =>
  new RuleSyncError('The owner has already answered this card', 'conflict', 'cardClosed');

const isOpen = (task: Task): boolean => task.status === 'blocked' && task.blockedBy === 'patrick';

// The record and card of an unimportable-file question; another user's, or any other task, is none.
const cardOf = async (userId: number, taskId: number): Promise<OpenedCard> => {
  const record = await RuleSyncFile.findOne({
    where: { userId, conflictTaskId: taskId, conflictKind: 'unimportable' },
  });
  const task = record === null ? null : await Task.findOne({ where: { id: taskId, userId } });
  if (record === null || task === null) throw notACard();
  return { record, task };
};

const projectRowOf = async (userId: number, projectId: number): Promise<Project> => {
  const row = await Project.findOne({ where: { id: projectId, userId } });
  if (row === null) throw notACard();
  return row;
};

const readableProject = (row: Project): RepoProject => {
  if (row.status !== 'ready' || !row.hubCheckout) {
    throw new RuleSyncError(
      `${row.name} is not ready or its folder is not the hub's checkout, so its repository cannot be read`,
      'conflict',
      'projectNotReady',
    );
  }
  return repoProjectFrom(row);
};

// The file at the default branch tip; null when the project has no default branch or no such file.
const fileAtBase = async (
  project: RepoProject,
  path: string,
): Promise<{ base: SyncBase; file: RepoRuleFile | null } | null> => {
  const base = await baseOf(project);
  if (base === null) return null;
  return { base, file: await readRuleFileAt(repoPath(project.id), base.tip, path) };
};

const fileUrlOf = (project: RepoProject, base: SyncBase | null, path: string): string | null =>
  project.github === null || base === null
    ? null
    : `https://github.com/${project.github.slug}/blob/${encodeURIComponent(base.branch)}/${path
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`;

const diagnosisOf = async (
  userId: number,
  record: RuleSyncFile,
  at: { file: RepoRuleFile | null } | null,
  patch: FieldPatch,
): Promise<Diagnosis> => {
  if (at === null) return unreadableFile('the project has no default branch yet');
  if (at.file === null) return unreadableFile('it is no longer on the default branch');
  if ('unreadable' in at.file) return unreadableFile(at.file.unreadable);
  return diagnoseRuleFile({
    userId,
    text: at.file.text,
    path: record.path,
    patch,
    ruleIdAtPath: record.ruleId,
  });
};

const viewOfCard = async (
  userId: number,
  { record, task }: OpenedCard,
  projectRow: Project,
): Promise<UnimportableRuleCard> => {
  const project = repoProjectFrom(projectRow);
  const at =
    projectRow.status === 'ready' && projectRow.hubCheckout
      ? await fileAtBase(project, record.path)
      : null;
  const diagnosis = await diagnosisOf(userId, record, at, {});
  return {
    taskId: task.id,
    projectId: projectRow.id,
    projectName: projectRow.name,
    path: record.path,
    open: isOpen(task),
    hasFrontmatter: diagnosis.hasFrontmatter,
    problems: diagnosis.problems,
    fields: diagnosis.fields,
    fixable: isFixable(diagnosis),
    limits: { nameMax: RULE_NAME_MAX, descriptionMax: RULE_DESCRIPTION_MAX },
    fileUrl: fileUrlOf(project, at?.base ?? null, record.path),
  };
};

/*
 * The user's open unimportable-file cards (the owner has not answered), each with what is wrong with
 * its file now, oldest card first. O(cards) git reads. A card the owner fixed (ownerFix.ts) is closed
 * and not listed.
 */
export const listUnimportableCards = async (userId: number): Promise<UnimportableRuleCards> => {
  const records = await RuleSyncFile.findAll({
    where: {
      userId,
      conflictKind: 'unimportable',
      conflictHubText: null,
      conflictTaskId: { [Op.ne]: null },
    },
    order: [['conflictTaskId', 'ASC']],
  });
  const tasks = await Task.findAll({
    where: {
      userId,
      id: records.map((record) => record.conflictTaskId).filter((id): id is number => id !== null),
      status: 'blocked',
      blockedBy: 'patrick',
    },
  });
  const cards: Array<UnimportableRuleCard> = [];
  for (const task of tasks) {
    const record = records.find((one) => one.conflictTaskId === task.id);
    if (record === undefined) continue;
    cards.push(
      await viewOfCard(userId, { record, task }, await projectRowOf(userId, record.projectId)),
    );
  }
  return { cards };
};

// One card, open or closed. 404 notUnimportableCard for a task that is none.
export const findUnimportableCard = async (
  userId: number,
  taskId: number,
): Promise<UnimportableRuleCard> => {
  const opened = await cardOf(userId, taskId);
  return viewOfCard(userId, opened, await projectRowOf(userId, opened.record.projectId));
};

const fieldsOf = (input: unknown): FieldPatch => v.parse(UnimportableFieldsInputSchema, input);

/*
 * What is wrong with the file if these fields were applied; writes nothing. A card whose file or
 * project cannot be read answers its fileUnfixable problem, as the card does.
 */
export const checkUnimportableFields = async (
  userId: number,
  taskId: number,
  input: unknown,
): Promise<UnimportableCheck> => {
  const patch = fieldsOf(input);
  const { record } = await cardOf(userId, taskId);
  const row = await projectRowOf(userId, record.projectId);
  const at =
    row.status === 'ready' && row.hubCheckout
      ? await fileAtBase(repoProjectFrom(row), record.path)
      : null;
  return { problems: (await diagnosisOf(userId, record, at, patch)).problems };
};

// Refuses a diagnosis with problems: a refused field is a 400 naming it, a taken name alone a 409.
const refuseProblems = (diagnosis: Diagnosis): void => {
  const unfixable = diagnosis.problems.find((problem) => problem.kind === 'fileUnfixable');
  if (unfixable !== undefined) {
    throw new RuleSyncError(
      `${unfixable.message} The card cannot fix this: dismiss it and fix the file in the repository.`,
      'conflict',
      'fileNotFixable',
    );
  }
  const issues = diagnosis.problems.map((problem) => ({
    path: problem.field,
    message: problem.message,
  }));
  const [first] = diagnosis.problems;
  if (first === undefined) return;
  if (diagnosis.problems.every((problem) => problem.kind === 'nameTaken')) {
    throw new RuleSyncError(first.message, 'conflict', 'nameTaken', issues);
  }
  throw new RuleSyncError(
    `Not imported: ${diagnosis.problems.map((problem) => problem.message).join(' ')}`,
    'invalid',
    'invalidField',
    issues,
  );
};

// Whether the commit `tip` holds, at `path`, the file `fixedText` says, as that commit's Prettier
// leaves it.
const holdsFile = async (
  project: RepoProject,
  tip: string | null,
  path: string,
  fixedText: string,
): Promise<boolean> => {
  if (tip === null) return false;
  const repoDir = repoPath(project.id);
  const file = await readRuleFileAt(repoDir, tip, path);
  if (file === null || 'unreadable' in file) return false;
  try {
    const format = await formatterFor(repoDir, tip, repositoryLabel(project));
    const [held, fixed] = [
      await canonRuleFile(file.text, path, format),
      await canonRuleFile(fixedText, path, format),
    ];
    return held.ok && fixed.ok && held.text === fixed.text;
  } catch (error) {
    // the fix is already saved: a repository whose Prettier setup the hub refuses (the sync card says
    // so) holds nothing it can compare, so the file is reported as not published yet, not as a failure
    if (error instanceof RuleFormatError) return false;
    throw error;
  }
};

// Where the fixed file is after the pass: the default branch, the open pull request or branch, or
// not sent yet.
const publishedOf = async (
  project: RepoProject,
  path: string,
  fixedText: string,
): Promise<RuleFilePublished> => {
  const repoDir = repoPath(project.id);
  const base = await baseOf(project);
  if (base !== null && (await holdsFile(project, base.tip, path, fixedText))) {
    return { kind: 'landed' };
  }
  const stored = await RuleSyncProject.findByPk(project.id);
  if (stored === null) return { kind: 'pending' };
  const tip =
    project.github === null
      ? await repoGit.tipOf(repoDir, `refs/heads/${stored.branch}`)
      : await repoGit.remoteTip(repoDir, stored.branch);
  if (!(await holdsFile(project, tip, path, fixedText))) return { kind: 'pending' };
  if (project.github === null) return { kind: 'branch', branch: stored.branch };
  if (stored.prNumber === null) return { kind: 'pending' };
  return {
    kind: 'pullRequest',
    number: stored.prNumber,
    url: `https://github.com/${project.github.slug}/pull/${stored.prNumber}`,
    branch: stored.branch,
  };
};

const fixWithin = async (
  userId: number,
  taskId: number,
  patch: FieldPatch,
): Promise<UnimportableFixResult> => {
  const { record, task } = await cardOf(userId, taskId);
  if (!isOpen(task)) throw cardClosed();
  const row = await projectRowOf(userId, record.projectId);
  const project = readableProject(row);
  const at = await fileAtBase(project, record.path);
  if (at?.file === null || at === null) {
    throw new RuleSyncError(
      `${record.path} is no longer on the default branch`,
      'conflict',
      'fileGone',
    );
  }
  const diagnosis = await diagnosisOf(userId, record, at, patch);
  refuseProblems(diagnosis);
  const { file } = at;
  if (diagnosis.ruleFields === null || diagnosis.text === null || 'unreadable' in file) {
    throw new RuleSyncError('The file cannot be read', 'conflict', 'fileNotFixable');
  }
  const { ruleFields, text: fixedText } = diagnosis;
  const saved = await saveFixedRule({
    userId,
    taskId,
    record,
    ruleFields,
    fixedText,
    brokenText: file.text,
  });
  try {
    await syncProjectNow(userId, project.id);
  } catch (error) {
    // the rule is in and the card closed: the next pass sends the file
    console.warn(
      `Rules sync of project ${project.id} could not send the owner's fix of ${record.path} (${error instanceof Error ? error.message : 'unexpected error'})`,
    );
  }
  const closed = await Task.findOne({ where: { id: taskId, userId } });
  if (closed === null) throw notACard();
  return {
    task: await viewOfTask(userId, closed),
    ruleId: saved.id,
    ruleName: saved.name,
    path: record.path,
    published: await publishedOf(project, record.path, fixedText),
  };
};

// Imports the fixed rule, remembers the fix on the path's record and closes the card, as one write.
const saveFixedRule = async ({
  userId,
  taskId,
  record,
  ruleFields,
  fixedText,
  brokenText,
}: {
  userId: number;
  taskId: number;
  record: RuleSyncFile;
  ruleFields: NonNullable<Diagnosis['ruleFields']>;
  fixedText: string;
  brokenText: string;
}): Promise<{ id: number; name: string }> => {
  const input = { ...ruleFields, roleIds: [], projectId: record.projectId };
  try {
    // a project rule written inside a pass asks for no pass of its own: the caller runs it after
    return await withinSyncPass(async () =>
      inBoardTransaction(userId, async (write) => {
        const existing =
          record.ruleId === null
            ? null
            : await Rule.findOne({
                where: { id: record.ruleId, userId, projectId: record.projectId },
                transaction: write.transaction,
              });
        const rule =
          existing === null
            ? await saveRule(userId, input, write.transaction)
            : await updateRule(userId, existing.id, input, write.transaction);
        await record.update(
          { ruleId: rule.id, ...ownerFixPatch({ taskId, brokenText, fixedText }) },
          { transaction: write.transaction },
        );
        await closeFiled(write, taskId, 'Fixed on the card and imported', 'done');
        return { id: rule.id, name: rule.name };
      }),
    );
  } catch (error) {
    if (error instanceof LibraryError && error.kind === 'conflict') {
      throw new RuleSyncError(
        `Not imported: a rule named ${ruleFields.name} was added since you opened this. Pick another name.`,
        'conflict',
        'nameTaken',
        [{ path: 'name', message: `A rule named ${ruleFields.name} already exists.` }],
      );
    }
    throw error;
  }
};

/*
 * The owner's fix: rewrites the sent fields in the file, imports the rule, closes the card done and
 * sends the file change through the rules sync's publish. Refusals are listed with the routes in
 * shared/validation/RuleSync.ts. O(file size) plus the pass's git reads.
 */
export const fixUnimportable = async (
  userId: number,
  taskId: number,
  input: unknown,
): Promise<UnimportableFixResult> => {
  const patch = fieldsOf(input);
  if (patch.name === undefined && patch.description === undefined) {
    throw new RuleSyncError('Send the corrected name or description', 'invalid', 'nothingToChange');
  }
  const { record } = await cardOf(userId, taskId);
  return withProjectLock(record.projectId, async () => fixWithin(userId, taskId, patch));
};

/*
 * Closes the card (cancelled) and imports nothing; the sync asks again only if the file changes
 * (the record keeps the texts, conflictWithdrawn).
 */
export const dismissUnimportable = async (
  userId: number,
  taskId: number,
): Promise<UnimportableDismissResult> => {
  const { record } = await cardOf(userId, taskId);
  return withProjectLock(record.projectId, async () => {
    const current = await cardOf(userId, taskId);
    if (!isOpen(current.task)) throw cardClosed();
    await inBoardTransaction(userId, async (write) => {
      await closeFiled(write, taskId, 'Dismissed by the owner', 'cancelled');
      await current.record.update({ conflictWithdrawn: true }, { transaction: write.transaction });
    });
    const closed = await Task.findOne({ where: { id: taskId, userId } });
    if (closed === null) throw notACard();
    return { task: await viewOfTask(userId, closed) };
  });
};
