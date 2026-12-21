import type { ReactElement } from 'react';

import type { ArtifactShare } from './api';

export const ShareTag = ({
  share,
}: {
  readonly share: ArtifactShare | null;
}): ReactElement | null => {
  if (share === null || share.status !== 'active') return null;
  return share.access === 'public' ? (
    <span className="rounded-chip bg-warn-soft px-1.5 py-[3px] text-micro font-medium text-warn">
      Public
    </span>
  ) : (
    <span className="rounded-chip bg-acc-soft px-1.5 py-[3px] font-mono text-micro font-medium text-acc">
      {share.emails.length}
    </span>
  );
};
