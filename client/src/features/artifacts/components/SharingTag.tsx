import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactRow } from '../api/types';

interface SharingTagProps {
  readonly artifact: Pick<ArtifactRow, 'sharing' | 'sharedWith'>;
  readonly showNotShared?: boolean;
}

export const SharingTag = ({
  artifact,
  showNotShared = true,
}: SharingTagProps): ReactElement | null => {
  if (artifact.sharing === 'public') {
    return (
      <span className="inline-flex items-center gap-[5px] rounded-chip bg-warn-soft py-[3px] pr-[7px] pl-1.5 text-label leading-none font-medium text-warn">
        <Icon name="globe" size={12} />
        Public
      </span>
    );
  }
  if (artifact.sharing === 'email') {
    return (
      <span className="inline-flex items-center gap-[5px] rounded-chip bg-acc-soft py-[3px] pr-[7px] pl-1.5 text-label leading-none font-medium text-acc">
        <Icon name="users" size={12} />
        Email <b className="font-mono font-medium">{artifact.sharedWith}</b>
      </span>
    );
  }
  return showNotShared ? <span className="text-label text-dim">Not shared</span> : null;
};
