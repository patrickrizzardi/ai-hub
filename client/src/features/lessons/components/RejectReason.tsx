import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/TextInput';

const quickReasons = [
  'Already covered by a rule',
  'Not worth the cost',
  'Duplicate of another lesson',
  'One-off, won’t recur',
];

interface RejectReasonProps {
  readonly question: string;
  readonly confirmLabel: string;
  readonly onCancel: () => void;
  readonly onConfirm: (reason: string) => void;
}

export const RejectReason = ({
  question,
  confirmLabel,
  onCancel,
  onConfirm,
}: RejectReasonProps): ReactElement => {
  const fieldId = useId();
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  return (
    <div
      className="grid gap-2"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onCancel();
        }
      }}
    >
      <label htmlFor={fieldId} className="text-label leading-normal text-dim">
        {question}
      </label>
      <TextInput
        id={fieldId}
        autoFocus
        value={reason}
        placeholder="e.g. Already covered by the Git Protocol"
        className="min-h-8 bg-surface py-1.5 text-ui leading-normal"
        onChange={(event) => setReason(event.target.value)}
      />
      <div className="flex flex-wrap gap-1.5">
        {quickReasons.map((quick) => (
          <button
            key={quick}
            type="button"
            className="min-h-6 cursor-pointer rounded-chip border border-line-strong bg-surface px-2 py-[3px] text-small leading-normal text-prose hover:border-control-edge max-sm:min-h-10"
            onClick={() => setReason(quick)}
          >
            {quick}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="secondary"
          className="min-h-7 max-sm:min-h-10"
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          variant="danger-solid"
          className="min-h-7 max-sm:min-h-10"
          disabled={trimmed === ''}
          onClick={() => onConfirm(trimmed)}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
};
