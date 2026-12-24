import { useMemo } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import { useSessionFiles } from '../../api/files';
import { useSeenImages, useSessionImages } from '../../api/images';
import type { FilesLoad } from './parts';

export interface SessionMedia {
  readonly images: ReadonlyArray<SessionImage>;
  readonly files: ReadonlyArray<SessionFile>;
  readonly filesLoad: FilesLoad;
  readonly count: number;
  readonly unseen: boolean;
  readonly markSeen: (ids: ReadonlyArray<string>) => void;
}

const none: ReadonlyArray<never> = [];

export const useSessionMedia = (sessionId: string): SessionMedia => {
  const imageList = useSessionImages(sessionId);
  const fileList = useSessionFiles(sessionId);
  const [seen, markSeen] = useSeenImages(sessionId);
  const images = imageList.data ?? none;
  const files = fileList.data ?? none;
  const { isError, isPending, refetch } = fileList;
  const filesLoad = useMemo<FilesLoad>(() => {
    if (isError) {
      return {
        state: 'error',
        retry: (): void => {
          refetch().catch(() => undefined);
        },
      };
    }
    return { state: isPending ? 'loading' : 'ready' };
  }, [isError, isPending, refetch]);
  const unseen = [...images, ...files].some((item) => item.source !== 'user' && !seen.has(item.id));
  return { images, files, filesLoad, count: images.length + files.length, unseen, markSeen };
};
