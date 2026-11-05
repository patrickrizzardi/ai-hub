import type { ReactElement } from 'react';

import type { ToolchainVersionView } from '@shared/validation/Toolchains';

import { Badge } from '@/components/ui/Badge';
import type { BadgeTone } from '@/components/ui/Badge';

interface Look {
  readonly tone: BadgeTone;
  readonly label: string;
  readonly dot?: true;
  readonly spinner?: true;
}

/** The chip's look for a version: installed, installing, failed, not installed, or not checked yet. */
const lookOf = (version: ToolchainVersionView, notInstalled: string): Look => {
  switch (version.state) {
    case 'installed':
      return { tone: 'ok', label: 'Installed', dot: true };
    case 'installing':
      return { tone: 'accent', label: 'Installing', spinner: true };
    case 'failed':
      return { tone: 'crit', label: 'Failed' };
    case 'notInstalled':
    default:
      // a version saved while its vendor could not be asked is not installed and not known to exist
      return version.verified === false
        ? { tone: 'warn', label: 'Not checked yet' }
        : { tone: 'neutral', label: notInstalled };
  }
};

/**
 * A version's install state as the chip every row shows: a dot or a spinner, the word. It is not a
 * live region: a row's state is read with the row, and a list of them would chatter on every push.
 */
export const StateBadge = ({
  version,
  notInstalled = 'Not installed',
  className,
}: {
  readonly version: ToolchainVersionView;
  /** The word for a version with nothing on disk: "Not installed", or "Not installed yet" on a project. */
  readonly notInstalled?: string;
  readonly className?: string;
}): ReactElement => {
  const look = lookOf(version, notInstalled);
  return (
    <Badge tone={look.tone} size="sm" {...(className === undefined ? {} : { className })}>
      {look.dot === true ? (
        <span aria-hidden="true" className="size-1.5 rounded-round bg-ok" />
      ) : null}
      {look.spinner === true ? (
        <span
          aria-hidden="true"
          className="size-2.5 animate-spinner rounded-round border-[1.5px] border-transparent border-t-current"
        />
      ) : null}
      {look.label}
    </Badge>
  );
};
