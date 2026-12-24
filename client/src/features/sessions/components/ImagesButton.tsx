import type { ReactElement } from 'react';

import { HeaderCountButton } from './HeaderCountButton';
import { useImageViewer } from './MediaViewer/Provider';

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
    <HeaderCountButton
      icon="image"
      label="Images"
      count={count}
      edged={unseen}
      aria-label={`All ${count} ${count === 1 ? 'image' : 'images'} in this session${unseen ? ', some not opened yet' : ''}`}
      onClick={(event) => viewer?.openGrid(event.currentTarget)}
    />
  );
};
