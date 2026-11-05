import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import * as v from 'valibot';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type {
  ServiceInstanceView,
  ServiceSettingsView,
  ServicesView,
} from '@shared/validation/Services';
import { ServiceSettingsPatchSchema } from '@shared/validation/Services';

import { TooltipProvider } from '@/components/ui/Tooltip';
import { DebounceDelay } from '@/lib/useDebounced';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { useServicesSocket } from './api/useServicesSocket';
import { ServicesPage } from './ServicesPage';

/*
 * A small in-memory hub for Settings › Services' flow test. The network is mocked at the HTTP
 * boundary (the injected fetch and socket), so the page's real request and cache code runs. It
 * refuses what the hub refuses (server/modules/services/settings.ts, instances.ts): switching off a
 * service a project attaches (409 serviceInUse naming the projects), a list the shared schema
 * refuses (400), and a wipe while a session holds the instance (409).
 */

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const stamp = '2026-11-01T12:00:00.000Z';

const setting = (
  service: string,
  label: string,
  isolation: ServiceSettingsView['isolation'],
  versions: Array<string>,
): ServiceSettingsView => ({
  service,
  label,
  isolation,
  repository: service,
  enabled: { value: true, source: 'stored', stored: true, fallback: false },
  allowedVersions: { value: versions, source: 'stored', stored: versions, fallback: versions },
  updatedAt: stamp,
});

export const instanceOf = (
  id: number,
  projectId: number,
  extra: Partial<ServiceInstanceView> = {},
): ServiceInstanceView => ({
  id,
  service: 'postgres',
  version: '17',
  projectId,
  port: 41530 + id,
  state: 'running',
  failure: null,
  memoryMb: 512,
  leases: 0,
  idleStopAt: null,
  createdAt: stamp,
  updatedAt: stamp,
  startedAt: stamp,
  wipedAt: null,
  ...extra,
});

const attachmentOn = ({
  id,
  projectName,
  instance,
  databases,
  sessions,
}: {
  readonly id: number;
  readonly projectName: string;
  readonly instance: ServiceInstanceView;
  readonly databases: Array<string>;
  readonly sessions: Array<string>;
}): AttachmentView => ({
  id,
  projectId: instance.projectId ?? 0,
  projectName,
  service: instance.service,
  label: 'Postgres',
  version: instance.version,
  isolation: 'instance-per-project',
  scope: 'project',
  user: `hub_p${instance.projectId ?? 0}`,
  databases,
  env: [],
  notes: [],
  instance,
  sessionsUsing: sessions.map((name, index) => ({ id: `s${index}`, name })),
  failure: null,
  failureKind: null,
  lastUsedAt: null,
  createdAt: stamp,
  updatedAt: stamp,
});

export interface ServicesServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  /** Sends one frame down every open socket, as the hub's push would. */
  readonly push: (frame: unknown) => void;
  /** Holds the version check for `version` until the returned release is called. */
  readonly holdCheck: (version: string) => () => void;
}

/** What the fake registry says of each tag: found, not there, or not reachable just now. */
const registry: Readonly<Record<string, 'exists' | 'missing' | 'unverified'>> = {
  '18': 'exists',
  '17.9.9': 'missing',
  '19': 'unverified',
};

/**
 * Postgres with two instances: Storefront's, which two sessions hold, and ai-hub's, which nothing
 * holds. Both projects attach Postgres, so it cannot be switched off.
 */
export const fakeServicesServer = ({
  attachmentsFail = false,
}: {
  /** GET /service-attachments answers 500, as a hub that cannot read them would. */
  readonly attachmentsFail?: boolean;
} = {}): ServicesServer => {
  const requests: Array<Recorded> = [];
  const holds = new Map<string, Promise<void>>();
  const sockets: Array<SocketLike> = [];
  let services: Array<ServiceSettingsView> = [
    setting('postgres', 'Postgres', 'instance-per-project', ['17', '16']),
  ];
  let instances: Array<ServiceInstanceView> = [
    instanceOf(1, 1, { leases: 2 }),
    instanceOf(2, 2, { idleStopAt: '2026-11-04T12:30:00.000Z' }),
  ];
  const instanceAt = (id: number): ServiceInstanceView => {
    const found = instances.find((instance) => instance.id === id);
    if (found === undefined) {
      throw new Error(`The fake hub has no instance ${id}`);
    }
    return found;
  };
  const attachments = (): Array<AttachmentView> => [
    attachmentOn({
      id: 11,
      projectName: 'Storefront',
      instance: instanceAt(1),
      databases: ['storefront'],
      sessions: ['Storefront lead', 'Checkout fixer'],
    }),
    attachmentOn({
      id: 12,
      projectName: 'ai-hub',
      instance: instanceAt(2),
      databases: ['ai_hub', 'ai_hub_test'],
      sessions: [],
    }),
  ];
  const view = (): ServicesView => ({
    idleMinutes: { value: 30, source: 'default', stored: null, fallback: 30 },
    services,
    updatedAt: stamp,
  });

  const patchService = (name: string, body: unknown): Response => {
    const parsed = v.safeParse(ServiceSettingsPatchSchema, body);
    if (!parsed.success) {
      return json({ error: 'Invalid input', issues: [] }, 400);
    }
    const current = services.find((service) => service.service === name);
    if (current === undefined) {
      return json({ error: 'No such service' }, 404);
    }
    if (parsed.output.enabled === false) {
      return json(
        {
          error:
            'Postgres cannot be switched off while ai-hub and Storefront attach it. Remove those attachments first.',
          code: 'serviceInUse',
        },
        409,
      );
    }
    const versions = parsed.output.allowedVersions ?? current.allowedVersions.value;
    const next: ServiceSettingsView = {
      ...current,
      allowedVersions: { ...current.allowedVersions, value: versions, stored: versions },
      updatedAt: '2026-11-02T12:00:00.000Z',
    };
    services = services.map((service) => (service.service === name ? next : service));
    return json(next);
  };

  const act = (id: number, verb: string): Response => {
    const instance = instances.find((held) => held.id === id);
    if (instance === undefined) {
      return json({ error: 'No such instance' }, 404);
    }
    if (verb === 'wipe' && instance.leases > 0) {
      return json({ error: 'A session is using it.' }, 409);
    }
    const next: ServiceInstanceView = {
      ...instance,
      state: verb === 'start' ? 'starting' : 'stopping',
      updatedAt: '2026-11-02T12:00:00.000Z',
    };
    instances = instances.map((held) => (held.id === id ? next : held));
    return json(next, 202);
  };

  const answer = (method: string, path: string, body: unknown): Response => {
    const service = /^\/services\/([a-z-]+)$/.exec(path);
    const action = /^\/service-instances\/(\d+)\/(start|stop|wipe)$/.exec(path);
    if (method === 'GET' && path === '/services') return json(view());
    if (method === 'GET' && path === '/service-instances') return json(instances);
    if (method === 'GET' && path === '/service-attachments') {
      return attachmentsFail
        ? json({ error: 'The hub could not read them.' }, 500)
        : json(attachments());
    }
    if (method === 'GET' && path === '/projects') return json([]);
    if (method === 'PATCH' && service?.[1] !== undefined) return patchService(service[1], body);
    if (method === 'POST' && action?.[1] !== undefined && action[2] !== undefined) {
      return act(Number(action[1]), action[2]);
    }
    return json({ error: `No fake route for ${method} ${path}` }, 404);
  };

  const check = async (body: unknown): Promise<Response> => {
    const version =
      typeof body === 'object' && body !== null && 'version' in body ? String(body.version) : '';
    await holds.get(version);
    return json({ status: registry[version] ?? 'exists', registry: 'Docker Hub' });
  };

  return {
    requests,
    holdCheck: (version) => {
      let release = (): void => undefined;
      holds.set(
        version,
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      return () => release();
    },
    push: (frame) => {
      for (const socket of sockets) {
        socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
      }
    },
    transport: {
      openSocket: () => {
        const socket: SocketLike = {
          onopen: null,
          onmessage: null,
          onclose: null,
          readyState: 1,
          send: () => undefined,
          close: () => undefined,
        };
        sockets.push(socket);
        return socket;
      },
      fetch: async (input, init) => {
        // like a real network, the answer arrives on a later tick, never during the call
        await Promise.resolve();
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        const method = init?.method ?? 'GET';
        const path = input.replace(/^\/api\/v1/, '');
        requests.push({ method, path, body });
        if (method === 'POST' && /^\/services\/[a-z-]+\/check-version$/.test(path)) {
          return check(body);
        }
        return answer(method, path, body);
      },
    },
  };
};

const ShellSocket = (): null => {
  useServicesSocket();
  return null;
};

/**
 * The Services page with the shell's services socket, wired to `transport`, with retries off, at
 * `entry` (a `#service-instance-<id>` link lands there).
 */
export const ServicesHarness = ({
  transport,
  entry = '/settings/services',
}: {
  readonly transport: Transport;
  readonly entry?: string;
}): ReactElement => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <ShellSocket />
          {/* the version lookup goes as soon as the field changes, so a test waits on the answer */}
          <DebounceDelay.Provider value={0}>
            <MemoryRouter initialEntries={[entry]}>
              <ServicesPage />
            </MemoryRouter>
          </DebounceDelay.Provider>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
