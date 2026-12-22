import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';

import type { ArtifactMark } from '../api/types';
import type { MarkEditing } from '../useMarkEditing';
import { UNDO_SHOWN_MS } from '../useMarkEditing';
import { useSecondsLeft } from '../useSecondsLeft';

export const RowActions = ({
  mark,
  editing,
}: {
  readonly mark: ArtifactMark;
  readonly editing: MarkEditing;
}): ReactElement => {
  const problem = editing.rowProblems.get(mark.id);
  return (
    <div className="grid gap-2 pr-3.5 pb-2.5 pl-[48px] max-sm:pl-3.5">
      {problem === undefined ? null : (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-control bg-crit-wash px-2.5 py-2 text-label text-prose ring-1 ring-crit-edge ring-inset"
        >
          <Icon name="warn" size={14} className="mt-px flex-none text-crit" />
          <span>
            <b className="font-semibold text-crit">Not deleted.</b> {problem}
          </span>
        </div>
      )}
      <div className="flex gap-1.5 max-sm:[&>button]:h-11 max-sm:[&>button]:flex-1">
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Edit mark ${mark.number}`}
          onClick={() => editing.startEdit(mark)}
        >
          <Icon name="edit" size={13} />
          Edit
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Delete mark ${mark.number}`}
          className="!text-crit hover:!bg-crit-wash"
          onClick={() => editing.remove(mark)}
        >
          <Icon name="trash" size={13} />
          Delete
        </Button>
      </div>
    </div>
  );
};

export const UndoLine = ({
  mark,
  editing,
}: {
  readonly mark: ArtifactMark;
  readonly editing: MarkEditing;
}): ReactElement => {
  const seconds = useSecondsLeft(UNDO_SHOWN_MS);
  const problem = editing.rowProblems.get(mark.id);
  return (
    <div className="grid gap-2 border-b border-line bg-surface px-3.5 py-2.5 text-label text-prose">
      <div className="flex flex-wrap items-center gap-2.5">
        <Icon name="trash" size={13} className="text-dim" />
        <span>Mark {mark.number} deleted.</span>
        <Button variant="secondary" size="sm" onClick={() => editing.undo(mark.id)}>
          <Icon name="retry" size={13} />
          Undo
        </Button>
        <span className="ml-auto font-mono text-small text-dim">{seconds} s</span>
      </div>
      {problem === undefined ? null : (
        <p role="alert" className="m-0 text-small text-crit">
          {problem}
        </p>
      )}
    </div>
  );
};
