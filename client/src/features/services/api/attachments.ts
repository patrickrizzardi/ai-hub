import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  AttachInput,
  AttachmentEditResult,
  AttachmentPatch,
  AttachmentView,
  AttachPreview,
  DetachResult,
  ServiceVariableView,
} from '@shared/validation/ServiceAttachment';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { dropAttachment, serviceKeys, swapAttachment } from './cache';

/*
 * A project's attachments: what attaching would make (the preview), attach, edit, remove, and the
 * variables they give. Paths follow server/transport/http/services.ts and
 * shared/validation/ServiceAttachment.ts. Each write answers with the whole row, swapped into the
 * cache with no refetch; a removal drops the row and its variables. The attachments are read from
 * the one list of every project's (useAllAttachments), which the services socket keeps live.
 */

/**
 * What attaching `input` to the project would make, with each name the hub would refuse. Writes
 * nothing; the last answer stays on screen while the next is on its way.
 */
export const useAttachPreview = (
  projectId: number,
  input: AttachInput | null,
): UseQueryResult<AttachPreview, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: [...serviceKeys.all, 'preview', projectId, input],
    queryFn: async () =>
      request<AttachPreview>('POST', `/projects/${projectId}/service-attachments/preview`, input),
    enabled: input !== null,
    placeholderData: keepPreviousData,
  });
};

/** Attaches a service; answers once the hub made the user and the databases. */
export const useAttach = (
  projectId: number,
): UseMutationResult<AttachmentView, ApiError, AttachInput> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input) =>
      request<AttachmentView>('POST', `/projects/${projectId}/service-attachments`, input),
    onSuccess: (attachment) => {
      swapAttachment(client, attachment);
    },
  });
};

export interface EditInput {
  readonly id: number;
  readonly patch: AttachmentPatch;
}

/** Renames, adds or removes variables and adds or removes databases, in one go. */
export const useEditAttachment = (): UseMutationResult<
  AttachmentEditResult,
  ApiError,
  EditInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }) =>
      request<AttachmentEditResult>('PATCH', `/service-attachments/${id}`, patch),
    onSuccess: ({ dropped: _dropped, ...attachment }) => {
      swapAttachment(client, attachment);
    },
  });
};

/** Removes an attachment: its databases, its user and its variables go. */
export const useDetach = (): UseMutationResult<DetachResult, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<DetachResult>('DELETE', `/service-attachments/${id}`),
    onSuccess: (result) => {
      dropAttachment(client, result.id);
    },
  });
};

/** Every variable the user's projects take from a service, for the Secrets lists. */
export const useServiceVariables = (): UseQueryResult<Array<ServiceVariableView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: serviceKeys.variables,
    queryFn: async () => request('GET', '/secrets/service-variables'),
  });
};
