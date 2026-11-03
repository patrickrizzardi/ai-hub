import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { cx } from '@/lib/cx';

interface EditorStripProps {
  /** The On and Off switch, for a setting where 0 means off. */
  readonly leading?: ReactNode;
  /** The field with its label, unit and the hub's refusal. */
  readonly field: ReactNode;
  /** The lines that say what is in force, what would be saved and what is allowed. */
  readonly hint: ReactNode;
  readonly canSave: boolean;
  readonly busy: boolean;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}

/** Phone buttons are at least 44px tall and share the row. */
const phoneButton = 'max-sm:min-h-11 max-sm:flex-1 max-sm:text-ui';

/**
 * The strip a row opens under itself to edit one setting: field, what would change, Save and
 * Cancel. Nothing reaches the hub until Save.
 */
export const EditorStrip = ({
  leading,
  field,
  hint,
  canSave,
  busy,
  onSave,
  onCancel,
}: EditorStripProps): ReactElement => (
  <div
    className={cx(
      'mt-2.5 flex flex-col gap-2 border-t border-line pt-3',
      'sm:mt-3.5 sm:flex-row sm:flex-wrap sm:gap-x-5 sm:gap-y-3 sm:pt-3.5',
      leading === undefined ? 'sm:items-center' : 'sm:items-start',
    )}
  >
    {leading}
    {field}
    {hint}
    <div className="mt-1 flex gap-2 sm:mt-0 sm:ml-auto">
      <Button
        size="sm"
        variant="ghost"
        className={cx(
          phoneButton,
          'px-3! py-[7px]! max-sm:bg-surface-2 max-sm:text-fg max-sm:ring-1 max-sm:ring-line max-sm:ring-inset',
        )}
        disabled={busy}
        onClick={onCancel}
      >
        Cancel
      </Button>
      <Button
        size="sm"
        className={cx(phoneButton, 'px-3.5! py-[7px]!')}
        disabled={!canSave || busy}
        onClick={onSave}
      >
        Save
      </Button>
    </div>
  </div>
);
