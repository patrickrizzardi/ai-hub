import type { ReactElement } from 'react';
import { Fragment } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';

import { useMissingToolchains } from '../api/queries';
import { attachedWords, missingNames } from '../logic/missing';

/**
 * The strip under a project's header when its repo needs a toolchain the project has not attached
 * (card #457). It shows nothing while the hub is reading the repo, when nothing is missing, and when
 * the repo cannot be read (that is logged, never shown: a warning surface is not an error page).
 * There is nothing to dismiss: it is true until the toolchain is attached.
 */
export const MissingToolchainStrip = ({
  projectId,
  ready,
  onOpenToolchains,
}: {
  readonly projectId: number;
  /** The project's checkout exists: a project still cloning has nothing to read. */
  readonly ready: boolean;
  readonly onOpenToolchains: () => void;
}): ReactElement | null => {
  const { data } = useMissingToolchains(projectId, ready);
  if (data === undefined || data.missing.length === 0) {
    return null;
  }
  const { missing } = data;
  return (
    <div className="flex-none border-b border-line-solid bg-rail px-4 py-2.5 max-sm:px-3">
      <InlineNotice
        tone="warn"
        actionsFullOnPhone
        actions={
          <Button
            variant="warn-outline"
            size="sm"
            className="max-sm:min-h-11"
            onClick={onOpenToolchains}
          >
            Open Toolchains
          </Button>
        }
      >
        <Icon name="warn" size={14} className="mr-1.5 inline align-[-2px]" />
        This repo uses <b>{missingNames(missing)}</b> (
        {missing.map((one, index) => (
          <Fragment key={one.toolchain}>
            {index === 0 ? '' : ', '}
            <span className="font-mono">{one.file}</span>
          </Fragment>
        ))}
        ), but {attachedWords(missing)}.
      </InlineNotice>
    </div>
  );
};
