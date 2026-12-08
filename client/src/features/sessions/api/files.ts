import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

import type { SessionFile, SessionFileList } from '@shared/validation/SessionFile';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { sessionKeys } from './cache';

/**
 * Every file a message of the session carried: messages oldest first, each message's files in the
 * order attached. Read on load and again after every
 * reconnect (the socket invalidates every session key), with each `fileAdded` between reads put
 * in by `addFile`. A message the live view shows before the transcript holds it takes its files
 * from here when it did not come from this page's own send.
 */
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

/**
 * Puts a file an event announced into its session's list, replacing one held with its id. An
 * agent's shared file is in no list (it rides in no message): the live view shows it under its call.
 */
export const addFile = (client: QueryClient, file: SessionFile): void => {
  if (file.source === 'agent') {
    return;
  }
  client.setQueryData<ReadonlyArray<SessionFile>>(sessionKeys.files(file.sessionId), (held) => {
    if (held === undefined) {
      return undefined;
    }
    return held.some((one) => one.id === file.id)
      ? held.map((one) => (one.id === file.id ? file : one))
      : [...held, file];
  });
};
