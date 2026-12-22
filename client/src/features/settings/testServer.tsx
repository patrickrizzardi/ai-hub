import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import * as v from 'valibot';

import type {
  HubChoiceSetting,
  HubListSetting,
  HubSetting,
  HubSettingName,
  HubSettingsView,
  HubToggleSetting,
} from '@shared/validation/HubSettings';
import {
  hubChoiceSpecs,
  hubListSpecs,
  hubSettingNames,
  hubSettingSpecs,
  HubSettingsPatchSchema,
  hubToggleSpecs,
} from '@shared/validation/HubSettings';

import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { SettingsPage } from './SettingsPage';

/*
 * A small in-memory hub for the Settings page's flow test. The network is mocked at the HTTP
 * boundary (the injected fetch), so the page's real request code runs. A PATCH is judged by the
 * hub's own schema (shared/validation/HubSettings.ts) and refused the way the hub refuses invalid
 * input: a 400 with `error` and an `issues` list carrying the reason.
 */

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const fresh = (): HubSettingsView => {
  const numeric = Object.fromEntries(
    hubSettingNames.map((name) => {
      const { fallback } = hubSettingSpecs[name];
      const setting: HubSetting = { value: fallback, source: 'default', stored: null, fallback };
      return [name, setting] as const;
    }),
  ) as Record<HubSettingName, HubSetting>;
  const gate = hubChoiceSpecs.taskDependencyGate.fallback;
  const choice: HubChoiceSetting = { value: gate, source: 'default', stored: null, fallback: gate };
  const refusal = hubToggleSpecs.refuseContextLimitWorkers.fallback;
  const toggle: HubToggleSetting = {
    value: refusal,
    source: 'default',
    stored: null,
    fallback: refusal,
  };
  const naming = hubToggleSpecs.autoNameSessions.fallback;
  const namingToggle: HubToggleSetting = {
    value: naming,
    source: 'default',
    stored: null,
    fallback: naming,
  };
  const levelsFallback = [...hubListSpecs.contextNudgeLevels.fallback];
  const levels: HubListSetting = {
    value: levelsFallback,
    source: 'default',
    stored: null,
    fallback: levelsFallback,
  };
  return {
    ...numeric,
    contextNudgeLevels: levels,
    taskDependencyGate: choice,
    refuseContextLimitWorkers: toggle,
    autoNameSessions: namingToggle,
    updatedAt: '2026-11-01T12:00:00.000Z',
  };
};

export interface SettingsServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
}

/**
 * The hub's /settings route with every setting at its default: undefined for any other path. Other
 * features' fake hubs (the Notes page's Budget tab edits a setting) take it for their /settings.
 */
export const fakeSettingsRoute = (): ((
  path: string,
  method: string,
  body: unknown,
) => Response | undefined) => {
  let settings = fresh();
  return (path, method, body) => {
    if (path !== '/settings') {
      return undefined;
    }
    if (method === 'GET') {
      return json(settings);
    }
    const parsed = v.safeParse(HubSettingsPatchSchema, body);
    if (!parsed.success) {
      const issues = parsed.issues.map((issue) => ({
        path: v.getDotPath(issue) ?? '',
        message: issue.message,
      }));
      return json({ error: 'Invalid input', issues }, 400);
    }
    const next = { ...settings } as Record<string, unknown>;
    for (const [name, value] of Object.entries(parsed.output)) {
      const current = settings[name as keyof HubSettingsView] as
        HubSetting | HubListSetting | HubChoiceSetting | HubToggleSetting;
      next[name] =
        value === null
          ? { ...current, value: current.fallback, source: 'default', stored: null }
          : { ...current, value, source: 'stored', stored: value };
    }
    settings = next as unknown as HubSettingsView;
    return json(settings);
  };
};

/** The hub with every setting at its default. */
export const fakeSettingsServer = (): SettingsServer => {
  const route = fakeSettingsRoute();
  const requests: Array<Recorded> = [];
  const answer = (path: string, method: string, body: unknown): Response => {
    requests.push({ method, path, body });
    return route(path, method, body) ?? json({ error: `No fake route for ${method} ${path}` }, 404);
  };
  return {
    requests,
    transport: {
      openSocket: null,
      fetch: async (input, init) => {
        // like a real network, the answer arrives on a later tick, never during the call
        await Promise.resolve();
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        return answer(input.replace(/^\/api\/v1/, ''), init?.method ?? 'GET', body);
      },
    },
  };
};

/** The Settings page wired to `transport`, with retries off so a failure shows at once. */
export const SettingsHarness = ({ transport }: { readonly transport: Transport }): ReactElement => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </TransportProvider>
    </QueryClientProvider>
  );
};
