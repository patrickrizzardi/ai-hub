import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';
import type { HubSettingsPatch, HubSettingsView } from '@shared/validation/HubSettings';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { notesKeys } from '../../notes/api/cache';

/* Every Settings read and write. Paths follow server/transport/http/settings.ts. */

/** The one key the settings are cached under; a save swaps its answer in here. */
export const settingsKey = ['settings'] as const;

/** Every setting with the value in force and where it comes from. */
export const useSettings = (): UseQueryResult<HubSettingsView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: settingsKey,
    queryFn: async () => request('GET', '/settings'),
  });
};

/**
 * Stores the settings the patch names (null clears one) and answers all of them again; the answer
 * replaces the cached settings, so the page shows the saved row with no refetch. A refusal (400)
 * throws an ApiError whose `issues` carry the reason.
 */
export const useUpdateSettings = (): UseMutationResult<
  HubSettingsView,
  ApiError,
  HubSettingsPatch
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (patch) => request<HubSettingsView>('PATCH', '/settings', patch),
    onSuccess: (settings) => {
      client.setQueryData<HubSettingsView>(settingsKey, settings);
      // the always-on budget is a setting: every agent's use against it is the hub's to recompute
      inBackground(client.invalidateQueries({ queryKey: notesKeys.budget }));
    },
  });
};
