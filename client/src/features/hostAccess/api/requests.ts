import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { SshRequestSetting } from '@shared/validation/SshAccess';

import { swapChange } from '../../inbox/api/cache';
import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { AccessRequest } from '../logic/accessRequest';
import { isAccessRequest } from '../logic/accessRequest';
import { hostKeys, swapAccessRequest, swapSshAccess } from './cache';
import type { SshAccess } from './types';

/*
 * The reads and writes of agents' SSH access requests that are not the Inbox's own: the requests
 * waiting in one session's chat, undoing a withdrawal, and the per-agent "can ask" switch. Approving
 * and rejecting go through the Inbox's useDecideChange (POST /library-changes/:id/approve|reject).
 */

/** The access requests of one session's chat, newest last; null reads nothing. */
export const useSessionAccessRequests = (
  sessionId: string | null,
): UseQueryResult<Array<AccessRequest>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: hostKeys.sessionRequests(sessionId ?? ''),
    queryFn: async () =>
      request<Array<LibraryChangeDetail>>('GET', `/sessions/${sessionId}/ssh-access-requests`).then(
        (list) => list.filter(isAccessRequest),
      ),
    enabled: sessionId !== null,
  });
};

/** Puts a withdrawn request back to waiting (the Undo of a withdrawal); answers the request whole. */
export const useRestoreRequest = (): UseMutationResult<LibraryChangeDetail, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) =>
      request<LibraryChangeDetail>('POST', `/library-changes/${id}/restore`),
    onSuccess: (detail) => {
      swapChange(client, detail);
      if (isAccessRequest(detail)) {
        swapAccessRequest(client, detail);
      }
    },
  });
};

/** Ends the agent's temporary access (the layer) at once; the base underneath is kept. */
export const useRevokeSshLayer = (
  agentId: number,
): UseMutationResult<SshAccess, ApiError, undefined> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => request<SshAccess>('DELETE', `/agents/${agentId}/ssh-access/layer`),
    onSuccess: (access) => swapSshAccess(client, access),
  });
};

/** One agent's "can ask for SSH access" setting, and why it is unavailable, if it is. */
export const useSshRequestSetting = (
  agentId: number,
): UseQueryResult<SshRequestSetting, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: hostKeys.requestSetting(agentId),
    queryFn: async () => request('GET', `/agents/${agentId}/ssh-request-setting`),
  });
};

/** Switches the agent's "can ask" on or off at once; off withdraws its waiting requests (listed in the answer). */
export const useSetSshRequestSetting = (
  agentId: number,
): UseMutationResult<SshRequestSetting, ApiError, boolean> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (canAsk) =>
      request<SshRequestSetting>('PUT', `/agents/${agentId}/ssh-request-setting`, { canAsk }),
    onSuccess: (setting) => {
      client.setQueryData(hostKeys.requestSetting(agentId), setting);
    },
  });
};
