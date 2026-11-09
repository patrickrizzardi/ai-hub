import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { useImageViewer } from './ImageViewer';

/**
 * The header's way to every image of the session: its count, and a cyan edge while some are
 * images you have not opened. On a phone it shows the icon and the count only.
 */
export const ImagesButton = ({
  count,
  unseen,
}: {
  readonly count: number;
  readonly unseen: boolean;
}): ReactElement => {
  const viewer = useImageViewer();
  return (
    <button
      type="button"
      aria-label={`All ${count} ${count === 1 ? 'image' : 'images'} in this session${unseen ? ', some not opened yet' : ''}`}
      onClick={(event) => viewer?.openGrid(event.currentTarget)}
      className={cx(
        'inline-flex items-center gap-1.5 rounded-control border-0 bg-surface-2 px-2.5 py-[7px] text-label leading-none font-medium whitespace-nowrap text-fg ring-1 ring-inset hover:bg-hover',
        unseen ? 'ring-acc-edge' : 'ring-line',
      )}
    >
      <Icon name="image" size={16} />
      <span className="max-sm:hidden">Images</span>
      <span className="font-mono text-acc">{count}</span>
    </button>
  );
};
