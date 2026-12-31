import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { BulkCount } from '@/components/ui/BulkBar';
import { DenseRow } from '@/components/ui/DenseRow';
import { NoteTag } from '@/components/ui/NoteTag';

import { bulkColumns, ChevronCell, NameCell, ScopeCell, TagCell } from '../components/ListParts';
import type { ItemChange } from '../logic/staged';
import { nextItemChange, shownCheck } from '../logic/staged';

/** What a click on the box will do, given how many of the selection have the item. */
const boxTip = (change: ItemChange, have: number, total: number): string => {
  if (change === 'add') {
    return 'Staged: add to every selected agent that lacks it. Nothing changes until you save.';
  }
  if (change === 'remove') {
    return 'Staged: remove from every selected agent. Nothing changes until you save.';
  }
  if (have >= total) {
    return `All ${total} have it. Untick to remove it from all.`;
  }
  if (have <= 0) {
    return `None have it. Tick to add it to all ${total}.`;
  }
  return `${have} of ${total} have it. Click to give it to all ${total}; click again to remove it from all; a third click keeps each as it is.`;
};

const stagedNote = (change: ItemChange, have: number, total: number): string | null => {
  if (change === 'keep') {
    return null;
  }
  const count = change === 'add' ? total - have : have;
  return `${change === 'add' ? '+' : '−'} ${plural(count, 'agent')}`;
};

/**
 * One item in bulk edit: the box shows whether all, some or none of the selection will have it
 * after the save, "2 of 3" says how many have it today, and a staged change is marked.
 */
export const BulkRow = ({
  name,
  detail,
  tag,
  tagTip,
  scope,
  prose = false,
  have,
  total,
  change,
  onChange,
  expanded,
  onSelect,
  locked,
}: {
  readonly name: string;
  readonly detail?: string;
  readonly tag: string;
  readonly tagTip?: string;
  readonly scope: string;
  readonly prose?: boolean;
  readonly have: number;
  readonly total: number;
  readonly change: ItemChange;
  readonly onChange: (change: ItemChange) => void;
  /** The row's details are open beneath it. */
  readonly expanded: boolean;
  /** A click on the row, not its box, opens or closes the details. */
  readonly onSelect: () => void;
  /** Why the item cannot be staged, when something else decides it; its box is then disabled. */
  readonly locked?: string | undefined;
}): ReactElement => {
  const check = shownCheck(change, have, total);
  const note = stagedNote(change, have, total);
  return (
    <DenseRow
      columns={bulkColumns}
      indent
      staged={change !== 'keep'}
      checked={check}
      checkboxDisabled={locked !== undefined}
      checkboxLabel={
        locked === undefined ? `${name}: ${have} of ${total} have it` : `${name}: locked`
      }
      checkboxTip={locked ?? boxTip(change, have, total)}
      onCheckedChange={() => onChange(nextItemChange(change, have, total))}
      expanded={expanded}
      onSelect={onSelect}
    >
      <NameCell
        name={name}
        detail={detail}
        on={check !== false}
        notes={note === null ? null : <NoteTag tone="accent">{note}</NoteTag>}
      />
      <TagCell tag={tag} tip={tagTip} />
      <ScopeCell prose={prose}>{scope}</ScopeCell>
      {locked === undefined ? (
        <BulkCount have={have} total={total} />
      ) : (
        <span className="text-right font-mono text-small leading-none text-faint">—</span>
      )}
      <ChevronCell open={expanded} />
    </DenseRow>
  );
};
