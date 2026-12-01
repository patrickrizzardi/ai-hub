import type { ReactElement, Ref } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { TextArea } from '@/components/ui/TextArea';
import { cx } from '@/lib/cx';

interface DetailFooterProps {
  /** Who reads the note: named in its placeholder. */
  readonly proposer: string;
  /** What the actions do, beside them. */
  readonly hint: string;
  /** Approve is off, with the reason in `hint`. */
  readonly approveOff: boolean;
  /** What the approving button says; a delete says Delete. */
  readonly approveWord?: string;
  /** Approving a delete deletes: the button takes the danger look. */
  readonly destructive?: boolean;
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

/**
 * The actions of a waiting request, pinned under the detail: Reject and Approve (Delete, in the
 * danger look, for a delete request), or while
 * rejecting, the note the proposer reads with Cancel and Send rejection. Approve is off for a
 * request the server does not fold that would be refused, with the reason beside it.
 */
export const DetailFooter = ({
  proposer,
  hint,
  approveOff,
  approveWord = 'Approve',
  destructive = false,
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
            // the box and its grip are two elements, so the focus ring is drawn once over both: inset,
            // so the footer's edge cannot clip it
            <div className="relative after:pointer-events-none after:absolute after:inset-0 after:rounded-control after:opacity-0 after:ring-2 after:ring-acc after:ring-inset focus-within:after:opacity-100">
              <TextArea
                id={id}
                autoFocus
                prose
                // the wrapper's overlay is the one focus ring; the field's own thin one is switched off
                className="focus-within:ring-control-edge!"
                minHeight={78}
                rows={3}
                value={note}
                onChange={(event) => onNoteChange(event.target.value)}
                placeholder={`What should ${proposer} change or leave alone?`}
              />
            </div>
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
          {hint}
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
          variant={destructive ? 'danger' : 'primary'}
          disabled={busy || approveOff}
          aria-describedby={approveOff ? 'approve-hint' : undefined}
          onClick={onApprove}
        >
          {approveWord}
        </Button>
      </div>
    )}
  </footer>
);

/** The footer of a request nobody can update: the one button, Dismiss, closes it with no note. */
export const DismissFooter = ({
  hint,
  busy,
  onDismiss,
}: {
  readonly hint: string;
  readonly busy: boolean;
  readonly onDismiss: () => void;
}): ReactElement => (
  <footer className="grid flex-none gap-3 border-t border-line-solid bg-region px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] max-[760px]:px-4">
    <div className="flex items-center justify-end gap-2">
      <span className="flex-1 text-label text-dim max-[760px]:hidden">{hint}</span>
      <Button variant="primary" disabled={busy} onClick={onDismiss} className={actionButton}>
        Dismiss
      </Button>
    </div>
  </footer>
);
