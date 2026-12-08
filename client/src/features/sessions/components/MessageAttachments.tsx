import type { ReactElement } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import { FileList } from './FileList';
import { ImageSet } from './ImageSet';

/**
 * What a message of yours carries, in your bubble above your words: its images as the set the chat
 * has always drawn, then its files as a list. Either may be empty.
 */
export const MessageAttachments = ({
  images,
  files,
}: {
  readonly images: ReadonlyArray<SessionImage>;
  readonly files: ReadonlyArray<SessionFile>;
}): ReactElement => (
  <>
    {images.length === 0 ? null : <ImageSet images={images} align="end" />}
    {files.length === 0 ? null : <FileList files={files} />}
  </>
);
