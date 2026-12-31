import type { ReactElement } from 'react';

import { HeaderCountButton } from './HeaderCountButton';
import { useMediaViewer } from './MediaViewer/Provider';

export const MediaButton = ({
  count,
  unseen,
  row = false,
}: {
  readonly count: number;
  readonly unseen: boolean;
  readonly row?: boolean;
}): ReactElement => {
  const viewer = useMediaViewer();
  const what = count === 1 ? '1 image, video or file' : `All ${count} images, videos and files`;
  return (
    <HeaderCountButton
      icon="media"
      label="Media"
      count={count}
      edged={unseen}
      row={row}
      aria-label={`${what} in this session${unseen ? ', some not opened yet' : ''}`}
      onClick={(event) => viewer?.openGrid(event.currentTarget)}
    />
  );
};
