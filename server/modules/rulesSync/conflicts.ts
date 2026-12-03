import { Op } from 'sequelize';
import Task from '../../database/models/Task';
import { shownText } from '../worktrees/errors';
import { closeFiled, fileForOwner, ownerDecision } from '../board/moves';
import { insertTask } from '../board/tasks';
import { inBoardTransaction } from '../board/write';

/*
 * The owner's questions of the rules sync, as cards of the project the Inbox already shows (a card
 * the hub files, unassigned and moved straight into blocked on the owner: board/moves.ts
 * fileForOwner). Two questions:
 *  - a conflict: the hub's rule and the repository's file both changed since they last agreed.
 *    Approve keeps the hub's version (the next sync sends it to the rules-sync pull request or
 *    commit); Reject takes the repository's version into the hub.
 *  - an unimportable file: the repository holds a file the hub cannot take in (the library's rules
 *    refuse its fields, or its name is already another rule's). The owner answers on the card
 *    (unimportable.ts): fix the name or description there, which imports the rule and sends the
 *    fixed file to the repository, or dismiss it. Approve and Reject (the generic card's buttons)
 *    only close it; the sync tries the file again when it changes.
 * The sync reads the answer on its next pass (cardAnswer) and then closes the card (closeCard).
 */

// The most of each text a card shows; the rest is said to be cut.
const SHOWN_MAX = 20_000;
const TITLE_MAX = 300;
const CONFLICT_TITLE_PREFIX = 'Rule sync conflict: ';

// The rule name a conflict card's title carries (cut with the title when it is over TITLE_MAX).
export const labelOfConflictTitle = (title: string): string =>
  title.startsWith(CONFLICT_TITLE_PREFIX) ? title.slice(CONFLICT_TITLE_PREFIX.length) : title;

export type CardAnswer =
  | { state: 'waiting' }
  | { state: 'approved' }
  | { state: 'rejected' }
  // the owner moved the card on without deciding, or it is gone
  | { state: 'withdrawn' };

// A code fence longer than any run of backticks in the text, so the text cannot close it.
const fenced = (text: string, language: string): string => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  const shown =
    text.length > SHOWN_MAX
      ? `${text.slice(0, SHOWN_MAX)}\n... (cut: ${text.length} characters)`
      : text;
  return `${fence}${language}\n${shown}\n${fence}`;
};

const titleOf = (text: string): string =>
  text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 1)}…` : text;

export interface ConflictCard {
  path: string;
  // the rule's name, or the path when the hub's rule is deleted
  label: string;
  // null: the hub has no rule at the path
  hubText: string | null;
  // null: the repository has no file at the path
  fileText: string | null;
  defaultBranch: string;
}

export const conflictCard = ({
  path,
  label,
  hubText,
  fileText,
  defaultBranch,
}: ConflictCard): { title: string; notes: string; reason: string } => ({
  title: titleOf(`${CONFLICT_TITLE_PREFIX}${label}`),
  reason: `Both the hub and ${defaultBranch} changed ${path}. Approve keeps the hub version; Reject takes the repository version.`,
  notes: [
    `The project rule at \`${path}\` changed in both the hub and the repository (\`${defaultBranch}\`) since they last agreed.`,
    '**Approve keeps the hub version**: the hub sends it to the rules-sync pull request (or commit). **Reject takes the repository version** into the hub.',
    `Hub version:\n\n${hubText === null ? '_No rule: it was deleted in the hub._' : fenced(hubText, 'markdown')}`,
    `Repository version:\n\n${fileText === null ? '_No file: it was deleted in the repository._' : fenced(fileText, 'markdown')}`,
  ].join('\n\n'),
});

export const unimportableCard = ({
  path,
  why,
  fileText,
}: {
  path: string;
  why: string;
  fileText: string | null;
}): { title: string; notes: string; reason: string } => ({
  title: titleOf(`Rule sync cannot import ${path}`),
  reason: `The hub cannot import ${path}: ${why}`,
  notes: [
    `The hub cannot import the repository file \`${path}\` as a project rule: ${why}`,
    'Fix the name or description on this card to import the rule (the hub writes the fix to the repository), or dismiss the card. You can also fix the file in the repository; the hub tries it again when it changes.',
    fileText === null ? '_The file cannot be shown._' : `File:\n\n${fenced(fileText, 'markdown')}`,
  ].join('\n\n'),
});

// Files a card for the owner in the project; answers its id.
export const fileCard = async (
  userId: number,
  projectId: number,
  card: { title: string; notes: string; reason: string },
): Promise<number> =>
  inBoardTransaction(userId, async (write) => {
    const actor = { kind: 'hub' } as const;
    const task = await insertTask(write, actor, {
      title: card.title,
      notes: card.notes,
      projectId,
    });
    await fileForOwner(write, actor, task, card.reason);
    return task.id;
  });

// How the owner answered the card; a card that is gone (or null) is withdrawn.
export const cardAnswer = async (userId: number, taskId: number | null): Promise<CardAnswer> => {
  if (taskId === null) return { state: 'withdrawn' };
  const answer = await inBoardTransaction(userId, async (write) => ownerDecision(write, taskId));
  if (answer.state === 'waiting' || answer.state === 'withdrawn') return { state: answer.state };
  return { state: answer.decision };
};

// Moves a card the sync filed to done (decided) or cancelled (no longer a question).
export const closeCard = async (
  userId: number,
  taskId: number | null,
  note: string,
  to: 'done' | 'cancelled',
): Promise<void> => {
  if (taskId === null) return;
  await inBoardTransaction(userId, async (write) => closeFiled(write, taskId, note, to));
};

export const PUBLISH_FAILED_TITLE = 'Rules sync cannot publish project rules';

/*
 * Tells the owner the sync cannot publish a project's rules: one card in the Inbox (the same
 * unassigned, blocked-on-owner card as the conflicts), filed only while the project has no open card
 * with this title, so the sync's every pass (each fetch runs one) does not file another. Never
 * throws: a failure here is logged, because the callers are failure paths already.
 */
export const reportPublishFailure = async (
  userId: number,
  projectId: number,
  why: string,
): Promise<void> => {
  try {
    const open = await Task.findOne({
      where: {
        userId,
        projectId,
        title: PUBLISH_FAILED_TITLE,
        status: { [Op.notIn]: ['done', 'cancelled'] },
      },
    });
    if (open !== null) return;
    await fileCard(userId, projectId, {
      title: PUBLISH_FAILED_TITLE,
      reason: `The hub cannot publish this project's rules to its repository: ${why}`,
      notes: [
        `The rules sync could not publish the project's rules to its repository: ${why}`,
        'The sync tries again on every pass. Fix the cause, then close this card.',
      ].join('\n\n'),
    });
  } catch (error) {
    console.warn(
      `Rules sync of project ${projectId}: could not file the publish failure card (${shownText(error) ?? 'unexpected error'})`,
    );
    if (shownText(error) === null) console.error(error);
  }
};
