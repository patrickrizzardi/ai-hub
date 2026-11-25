import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';

import type { ControlsDialogData } from '../logic/useControlsDialog';

/**
 * What the dialog's list area says while it has no rows: reading, failed, or nothing to list.
 * Renders nothing once rows are shown.
 */
export const ListStatus = ({
  data,
  reading,
  failed,
  empty,
}: {
  readonly data: ControlsDialogData;
  /** "Reading what would be interrupted…" */
  readonly reading: string;
  /** The text before the error message: "Couldn’t read what would be interrupted". */
  readonly failed: string;
  readonly empty: string;
}): ReactElement | null => {
  if (data.status === 'loading') {
    return (
      <p role="status" className="m-0 flex items-center gap-2 px-[18px] py-4 text-ui text-dim">
        <Spinner size={12} label="Loading" /> {reading}
      </p>
    );
  }
  if (data.status === 'error') {
    return (
      <p role="alert" className="m-0 px-[18px] py-4 text-ui text-crit">
        {failed}: {data.errorMessage}
      </p>
    );
  }
  if (data.rows.length === 0) {
    return <p className="m-0 px-[18px] py-4 text-ui text-dim">{empty}</p>;
  }
  return null;
};
