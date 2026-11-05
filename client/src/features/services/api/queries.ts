import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type {
  ServiceInstanceView,
  ServiceSettingsPatch,
  ServiceSettingsView,
  ServicesView,
} from '@shared/validation/Services';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { serviceKeys, swapInstance, swapServicesView, swapServiceSettings } from './cache';

/*
 * Settings › Services' reads and writes. Paths follow server/transport/http/services.ts. Each write
 * answers with the whole row, swapped into the cache with no refetch; how a start, stop or wipe
 * ends arrives later as a pushed instance (useServicesSocket).
 */

/** The idle timeout and every catalog service. */
export const useServicesView = (): UseQueryResult<ServicesView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: serviceKeys.settings,
    queryFn: async () => request('GET', '/services'),
  });
};

/** Every instance, oldest first. */
export const useServiceInstances = (): UseQueryResult<Array<ServiceInstanceView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: serviceKeys.instances,
    queryFn: async () => request('GET', '/service-instances'),
  });
};

/** Every attachment of the user's projects: which project and databases each instance holds. */
export const useAllAttachments = (): UseQueryResult<Array<AttachmentView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: serviceKeys.attachments,
    queryFn: async () => request('GET', '/service-attachments'),
  });
};

/** Saves the idle timeout in minutes; null clears it so the default applies. */
export const useUpdateIdleMinutes = (): UseMutationResult<
  ServicesView,
  ApiError,
  number | null
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (idleMinutes) =>
      request<ServicesView>('PATCH', '/services', { idleMinutes }),
    onSuccess: (view) => {
      swapServicesView(client, view);
    },
  });
};

export interface ServicePatchInput {
  readonly service: string;
  readonly patch: ServiceSettingsPatch;
}

/**
 * Switches a service on or off or replaces its allowed versions. Switching off a service projects
 * attach, or dropping a version one uses, is refused with 409 (`serviceInUse`, `versionInUse`)
 * naming the projects.
 */
export const useUpdateService = (): UseMutationResult<
  ServiceSettingsView,
  ApiError,
  ServicePatchInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ service, patch }) =>
      request<ServiceSettingsView>('PATCH', `/services/${service}`, patch),
    onSuccess: (setting) => {
      swapServiceSettings(client, setting);
    },
  });
};

export interface InstanceActionInput {
  readonly id: number;
  readonly verb: 'start' | 'stop' | 'wipe';
}

/**
 * Starts, stops or wipes an instance. The answer is the instance as the action began (starting,
 * stopping); the end arrives as a push. A wipe under a session's lease, or the daemon not
 * answering, is refused with 409.
 */
export const useInstanceAction = (): UseMutationResult<
  ServiceInstanceView,
  ApiError,
  InstanceActionInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, verb }) =>
      request<ServiceInstanceView>('POST', `/service-instances/${id}/${verb}`),
    onSuccess: (instance) => {
      swapInstance(client, instance);
    },
  });
};
