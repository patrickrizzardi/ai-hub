import type { LibraryChangeEntry } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { ItemId } from '@/components/ui/ItemId';

import { matchesId } from '../../library/logic/libraryLists';
import { kindWord } from '../logic/present';

/** The dot between the pieces of a row's third line. */
export const RowDot = (): ReactElement => (
  <span aria-hidden="true" className="text-faint">
    ·
  </span>
);

/**
 * What a change is about, as the row's third line ends: the item it changes with its id ("agent
 * #4"), "new rule" for a create (it has no id until approved), the pull request a git request is
 * about; nothing for the kinds whose target is no numbered item of the Library.
 */
const targetOf = (entry: LibraryChangeEntry, query: string): ReactElement | null => {
  if (entry.kind === 'git') {
    return entry.targetId === null ? null : (
      <span className="flex items-center gap-1.5">
        <span className="font-sans">PR</span>{' '}
        <ItemId id={entry.targetId} marked={matchesId(query, entry.targetId)} />
      </span>
    );
  }
  if (entry.kind === 'sshAccess' || entry.kind === 'toolchain' || entry.kind === 'org') {
    return null;
  }
  if (entry.targetId === null) {
    return <span>new {kindWord(entry.kind)}</span>;
  }
  return (
    <span className="flex items-center gap-1.5">
      <span className="font-sans">{kindWord(entry.kind)}</span>{' '}
      <ItemId id={entry.targetId} marked={matchesId(query, entry.targetId)} />
    </span>
  );
};

/** The target after its separating dot; nothing, dot included, for a kind with no target to show. */
export const ChangeTargetRef = ({
  entry,
  query,
}: {
  readonly entry: LibraryChangeEntry;
  /** The Inbox search, so a target found by its id is marked. */
  readonly query: string;
}): ReactElement | null => {
  const target = targetOf(entry, query);
  return target === null ? null : (
    <>
      <RowDot />
      {target}
    </>
  );
};
