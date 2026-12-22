import type { ReactElement } from 'react';
import { useEffect, useRef } from 'react';

import type { StuckNote } from './stuckNotes';

export const StuckNoteChip = ({
  note,
  onClear,
}: {
  readonly note: StuckNote;
  readonly onClear: () => void;
}): ReactElement => {
  const chip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    chip.current?.parentElement?.querySelector('textarea')?.focus();
  }, [note.focusRequest]);
  return (
    <div
      ref={chip}
      role="group"
      aria-label="Stuck note"
      className="m-2 mb-0 flex min-h-8 max-w-[calc(100%-16px)] min-w-0 items-center gap-2 justify-self-start rounded-chip border border-warn-edge bg-warn-soft py-0 pr-1 pl-2 text-small text-fg"
    >
      <span aria-hidden="true" className="flex-none text-warn">
        ?
      </span>
      <span className="min-w-0 truncate">{note.label}</span>
      <button
        type="button"
        aria-label="Clear the stuck note"
        onClick={onClear}
        className="grid size-6 flex-none cursor-pointer place-items-center rounded-chip border-0 bg-transparent p-0 text-dim hover:text-fg"
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
};
