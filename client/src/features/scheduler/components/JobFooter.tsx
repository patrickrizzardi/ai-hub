import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import type { JobForm } from './useJobForm';

const countWords = (count: number): string => `${plural(count, 'change')} not saved`;

/** The Save button's words: Create job for a new job, Save changes for a saved one. */
const saveWords = (isNew: boolean, saving: boolean): string => {
  if (saving) {
    return 'Saving…';
  }
  return isNew ? 'Create job' : 'Save changes';
};

/**
 * The editor's pinned footer (docs/mockups frame 8): Delete job… for a saved job, and, while there
 * are changes (always for a new job), the count of what is not saved, Discard and Save. A new job
 * says what it still needs.
 */
export const JobFooter = ({
  form,
  isNew,
  onDelete,
  onCancel,
  onDiscard,
}: {
  readonly form: JobForm;
  readonly isNew: boolean;
  readonly onDelete: () => void;
  /** A new job's Cancel: back to the list. */
  readonly onCancel: () => void;
  /** A saved job's Discard: the edits are dropped. */
  readonly onDiscard: () => void;
}): ReactElement => {
  const dirty = isNew || form.changes.length > 0;
  return (
    <footer className="flex flex-none flex-wrap items-center gap-2.5 border-t border-line-solid bg-rail px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] max-[760px]:px-4">
      {isNew ? null : (
        <Button variant="danger" size="sm" onClick={onDelete}>
          Delete job…
        </Button>
      )}
      {isNew && form.missing.length > 0 ? (
        <span className="ml-auto text-small text-dim">Needs {form.missing.join(', ')}</span>
      ) : null}
      {!isNew && form.changes.length > 0 ? (
        <span className="ml-auto text-small text-dim">{countWords(form.changes.length)}</span>
      ) : null}
      {dirty ? (
        <div className="ml-auto flex gap-2.5 max-[760px]:w-full">
          <Button
            variant="ghost"
            className="max-[760px]:min-h-11 max-[760px]:flex-1"
            onClick={isNew ? onCancel : onDiscard}
          >
            {isNew ? 'Cancel' : 'Discard'}
          </Button>
          <Button
            disabled={!form.canSave}
            className="max-[760px]:min-h-11 max-[760px]:flex-1"
            onClick={form.save}
          >
            {saveWords(isNew, form.saving)}
          </Button>
        </div>
      ) : null}
    </footer>
  );
};
