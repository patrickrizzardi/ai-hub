import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type {
  ServiceInstanceView,
  ServiceSettingsPatch,
  ServiceSettingsUpdate,
  ServicesView,
  VersionCheck,
} from '@shared/validation/Services';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { serviceKeys, swapInstance, swapServicesView, swapServiceSettings } from './cache';
import { noteInstances } from './startLogs';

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

/** Every instance, oldest first; each recovering start's lines go into its log (startLogs.ts). */
export const useServiceInstances = (): UseQueryResult<Array<ServiceInstanceView>, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  return useQuery({
    queryKey: serviceKeys.instances,
    queryFn: async () => {
      const list = await request<Array<ServiceInstanceView>>('GET', '/service-instances');
      noteInstances(client, list);
      return list;
    },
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
    mutationFn: async (idleMinutes) => request<ServicesView>('PATCH', '/services', { idleMinutes }),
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
  ServiceSettingsUpdate,
  ApiError,
  ServicePatchInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ service, patch }) =>
      request<ServiceSettingsUpdate>('PATCH', `/services/${service}`, patch),
    // the cache holds the settings as the GET and the push carry them, without the lookups
    onSuccess: ({ checked: _checked, ...setting }) => {
      swapServiceSettings(client, setting);
    },
  });
};

/**
 * Whether `version` is a tag on the service's image registry (POST /services/:service/check-version,
 * which changes nothing); null asks nothing. Each version is its own query, so an answer for a tag
 * the owner has typed past lands under that tag and never shows for the one in the field.
 */
export const useVersionCheck = (
  service: string,
  version: string | null,
): UseQueryResult<VersionCheck, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: [...serviceKeys.all, 'versionCheck', service, version],
    queryFn: async () =>
      request<VersionCheck>('POST', `/services/${service}/check-version`, { version }),
    enabled: version !== null,
    // the hub keeps a found tag 10 minutes and a missing one 1; asking again sooner learns nothing
    staleTime: 60_000,
    retry: false,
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

/**
 * Clears a failed Start or Stop once the instance it was pressed on has moved to another state (it
 * started anyway, a session started it, it was stopped): the failure is about the state it was
 * pressed in, so it does not stay red on a row that now runs.
 */
export const useClearWhenMoved = (
  failed: boolean,
  state: ServiceInstanceView['state'] | undefined,
  clear: () => void,
): void => {
  const at = useRef<ServiceInstanceView['state'] | undefined>(undefined);
  useEffect(() => {
    if (!failed) {
      at.current = undefined;
      return;
    }
    if (at.current === undefined) {
      at.current = state;
    } else if (at.current !== state) {
      clear();
    }
  });
};
