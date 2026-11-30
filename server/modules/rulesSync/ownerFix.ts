import type Rule from '../../database/models/Rules';
import type { RuleSyncFileAttributes } from '../../database/models/RuleSyncFile';

/*
 * The owner's fix of an unimportable file (unimportable.ts), as the path's sync record remembers it
 * until the default branch holds the fixed file. The fix imports the rule at once, so for a while the
 * hub has the rule and the default branch still has the broken file: the sync must send the fixed
 * file (not hold the path as it does for an unimportable file, and not ask the owner again).
 *
 * The record is the unimportable question, answered: conflictKind 'unimportable', the card's task,
 * conflictWithdrawn true (the card is closed), conflictFileText the broken file's text the fix was
 * made for, and conflictHubText the fixed file's text to send. An unimportable question that was
 * never fixed has conflictHubText null (sync.ts askUnimportable), so a text there marks the fix.
 * The record is a fix only while the default branch's file is still that broken text and the hub
 * still has the rule; otherwise the sync judges the path as it would any other.
 */

type FixRecord = Pick<
  RuleSyncFileAttributes,
  'conflictKind' | 'conflictHubText' | 'conflictFileText'
>;

// What the record holds when the owner's fix was made (unimportable.ts writes it with the rule).
export const ownerFixPatch = ({
  taskId,
  brokenText,
  fixedText,
}: {
  taskId: number;
  brokenText: string;
  fixedText: string;
}): Pick<
  RuleSyncFileAttributes,
  'conflictKind' | 'conflictTaskId' | 'conflictHubText' | 'conflictFileText' | 'conflictWithdrawn'
> => ({
  conflictKind: 'unimportable',
  conflictTaskId: taskId,
  conflictHubText: fixedText,
  conflictFileText: brokenText,
  conflictWithdrawn: true,
});

// Whether the record is an owner's fix, whatever the default branch holds now.
export const isOwnerFix = (record: FixRecord | null): boolean =>
  record?.conflictKind === 'unimportable' && record.conflictHubText !== null;

// The text to send for the path: the fixed file, while it is still the fix of the file the default
// branch holds (`rawFile`) and the hub still has the rule. Null for any other state.
export const ownerFixText = (
  record: FixRecord | null,
  rule: Rule | null,
  rawFile: string | null,
): string | null =>
  rule !== null && rawFile !== null && isOwnerFix(record) && record?.conflictFileText === rawFile
    ? record.conflictHubText
    : null;
