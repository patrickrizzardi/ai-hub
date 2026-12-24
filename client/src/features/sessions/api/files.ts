import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

import type { SessionFile, SessionFileList } from '@shared/validation/SessionFile';

import type { ApiError } from '../../library/api/http';
import { useRequest, useTransport } from '../../library/api/http';
import { sessionKeys } from './keys';
import { fileUrl } from './uploads';

export const useSessionFiles = (
  sessionId: string,
): UseQueryResult<ReadonlyArray<SessionFile>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.files(sessionId),
    queryFn: async () => {
      const { files } = await request<SessionFileList>('GET', `/sessions/${sessionId}/files`);
      return files;
    },
    refetchOnWindowFocus: false,
  });
};

export const addFile = (client: QueryClient, file: SessionFile): void => {
  client.setQueryData<ReadonlyArray<SessionFile>>(sessionKeys.files(file.sessionId), (held) => {
    if (held === undefined) {
      return undefined;
    }
    return held.some((one) => one.id === file.id)
      ? held.map((one) => (one.id === file.id ? file : one))
      : [...held, file];
  });
};

const NOT_FOUND = 404;

export const useFileGone = (file: SessionFile, enabled: boolean): boolean => {
  const transport = useTransport();
  const stored = useQuery({
    queryKey: sessionKeys.fileStored(file.id),
    enabled,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const answer = await transport.fetch(fileUrl(file.id), { headers: { Range: 'bytes=0-0' } });
      await answer.body?.cancel();
      if (answer.status === NOT_FOUND) {
        return false;
      }
      if (!answer.ok) {
        throw new Error(`The hub answered ${answer.status} for ${file.name}.`);
      }
      return true;
    },
  });
  return stored.data === false;
};
