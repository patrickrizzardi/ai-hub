import type { ReactElement } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { cx } from '@/lib/cx';

/** What happens next, by why it failed: the hub's `failure` is the cause alone. */
const nextOf = (attachment: AttachmentView): string => {
  if (attachment.failureKind === 'password') {
    // a service with its own instance per project loses the whole instance, whatever it lists
    const loses =
      attachment.isolation === 'instance-per-project'
        ? `removing it removes ${attachment.projectName}’s whole ${attachment.label} instance, its container and data volume, including ${attachment.databases.length === 0 ? 'every key' : 'any database not listed on it'}`
        : 'removing it drops its databases, their scratch databases and its user';
    return `Trying again will not help. To go on, remove the attachment and attach it again; ${loses}.`;
  }
  return `The next ${attachment.projectName} session start tries once to make it again; sessions fail to start until that works.`;
};

/**
 * Why an attachment's user or databases could not be made, and what happens next. A failure the
 * next session start can cure says it tries once more; one it cannot (a password the hub's key no
 * longer opens) says the way on is to remove and attach again, and what removing deletes. The cause is
 * the hub's, scrubbed of every password.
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
        {/* a service with no databases (Dragonfly) makes only a user */}
        Its {attachment.databases.length === 0 ? 'user' : 'user or databases'} could not be made on{' '}
        {attachment.label} {attachment.version}:
      </b>{' '}
      {attachment.failure} {nextOf(attachment)}
    </p>
  );
