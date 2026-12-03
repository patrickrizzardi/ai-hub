import type { TaskView } from '@shared/validation/Board';
import type { RuleConflictView } from '@shared/validation/RuleSync';

/** How the hub titles the card it files for a conflict (server/modules/rulesSync/conflicts.ts). */
const CONFLICT_TITLE_PREFIX = 'Rule sync conflict';

/**
 * Whether the card is titled as a rule-sync conflict. It decides only whether the Inbox asks the
 * hub for the conflicts; the diff itself shows only for a card the hub lists a conflict for.
 */
export const isConflictTitled = (task: Pick<TaskView, 'title'>): boolean =>
  task.title.startsWith(CONFLICT_TITLE_PREFIX);

/** The hub's open conflict for this card, or undefined: a card with none is not a conflict. */
export const conflictOfCard = (
  conflicts: ReadonlyArray<RuleConflictView>,
  taskId: number,
): RuleConflictView | undefined => conflicts.find((one) => one.taskId === taskId);

export interface ConflictDiffInput {
  /** Names the file and which versions are compared, and says which side was deleted. */
  readonly label: string;
  /** The repository's version; empty when the repository deleted the file. */
  readonly before: string;
  /** The hub's version; empty when the hub deleted the file. Approve writes this to the repository. */
  readonly after: string;
}

/**
 * The two versions as a diff reads them: the repository's (`fileText`) to the hub's (`hubText`), so
 * the diff is what Approve writes to the repository. A null side was deleted: it is said in the
 * label and diffed as empty text.
 */
export const conflictDiffInput = (conflict: RuleConflictView): ConflictDiffInput => {
  const from = conflict.fileText === null ? 'deleted in the repository' : 'repository version';
  const to = conflict.hubText === null ? 'deleted in the hub' : 'hub version';
  return {
    label: `${conflict.path}: ${from} → ${to}`,
    before: conflict.fileText ?? '',
    after: conflict.hubText ?? '',
  };
};
