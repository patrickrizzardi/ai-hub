import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement, Ref } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { TextArea } from '@/components/ui/TextArea';
import { cx } from '@/lib/cx';

import { proposerName, staleHint } from '../logic/present';

interface DetailFooterProps {
  readonly detail: LibraryChangeDetail;
  /** A decision is on its way to the server. */
  readonly busy: boolean;
  /** The note field is open: the owner is writing why the request is rejected. */
  readonly rejecting: boolean;
  readonly note: string;
  readonly onNoteChange: (note: string) => void;
  readonly onApprove: () => void;
  readonly onStartReject: () => void;
  readonly onCancelReject: () => void;
  readonly onSendReject: () => void;
  readonly rejectRef: Ref<HTMLButtonElement>;
}

const actionButton = 'max-[760px]:flex-1 max-[760px]:py-[13px]';

const idleHint = (detail: LibraryChangeDetail): string =>
  detail.operation === 'delete'
    ? 'Nothing is deleted until you approve. It cannot be undone.'
    : 'Nothing applies until you approve.';

/**
 * The actions of a waiting request, pinned under the detail: Reject and Approve (Delete, in the
 * danger look, for a delete request), or while
 * rejecting, the note the proposer reads with Cancel and Send rejection. Approve is off for a
 * stale request, with the reason beside it.
 */
export const DetailFooter = ({
  detail,
  busy,
  rejecting,
  note,
  onNoteChange,
  onApprove,
  onStartReject,
  onCancelReject,
  onSendReject,
  rejectRef,
}: DetailFooterProps): ReactElement => (
  <footer className="grid flex-none gap-3 border-t border-line-solid bg-region px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] max-[760px]:px-4">
    {rejecting ? (
      <>
        <Field label="Why? The agent reads this">
          {(id) => (
            <TextArea
              id={id}
              autoFocus
              prose
              minHeight={78}
              rows={3}
              value={note}
              onChange={(event) => onNoteChange(event.target.value)}
              placeholder={`What should ${proposerName(detail)} change or leave alone?`}
            />
          )}
        </Field>
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={onCancelReject}
            className={actionButton}
          >
            Cancel
          </Button>
          <Button variant="danger" disabled={busy} onClick={onSendReject} className={actionButton}>
            Send rejection
          </Button>
        </div>
      </>
    ) : (
      <div className="flex items-center justify-end gap-2">
        <span id="approve-hint" className="flex-1 text-label text-dim max-[760px]:hidden">
          {detail.stale ? staleHint(detail) : idleHint(detail)}
        </span>
        <Button
          ref={rejectRef}
          variant="danger"
          disabled={busy}
          onClick={onStartReject}
          className={actionButton}
        >
          Reject
        </Button>
        <Button
          // an Approve that is off reads as a flat well, not a faded button
          className={cx(
            actionButton,
            'disabled:bg-surface-2 disabled:text-dim disabled:opacity-100! disabled:ring-1 disabled:ring-line disabled:ring-inset',
          )}
          // approving a delete deletes: it looks and reads like the danger it is
          variant={detail.operation === 'delete' ? 'danger' : 'primary'}
          disabled={busy || detail.stale}
          aria-describedby={detail.stale ? 'approve-hint' : undefined}
          onClick={onApprove}
        >
          {detail.operation === 'delete' ? 'Delete' : 'Approve'}
        </Button>
      </div>
    )}
  </footer>
);
