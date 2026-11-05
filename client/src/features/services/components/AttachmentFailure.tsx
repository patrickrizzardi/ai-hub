import type { ReactElement } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { cx } from '@/lib/cx';

/**
 * Why an attachment's user or databases could not be made, and what happens next: the next session
 * start tries once more, and its project's sessions fail to start until one works. Removing it
 * drops its databases, so it is said as the last resort it is. The reason is the hub's, scrubbed of
 * every password.
 */
export const AttachmentFailure = ({
  attachment,
  boxed = false,
}: {
  readonly attachment: AttachmentView;
  /** A well of its own (the edit dialog), instead of a line under a row. */
  readonly boxed?: boolean;
}): ReactElement | null =>
  attachment.failure === null ? null : (
    <p
      role="alert"
      className={cx(
        'm-0 text-small leading-[1.45] text-crit',
        boxed && 'rounded-control bg-crit-wash px-3 py-2.5 ring-1 ring-crit-edge ring-inset',
      )}
    >
      <b className="font-medium">
        Its user or databases could not be made on {attachment.label} {attachment.version}:
      </b>{' '}
      {attachment.failure} The next {attachment.projectName} session start tries to make it again,
      and sessions fail to start until that works.{' '}
      {attachment.databases.length === 0
        ? 'Removing the attachment removes its user and what it holds.'
        : 'Removing the attachment drops its databases and their data, so do that only if the data can go.'}
    </p>
  );
