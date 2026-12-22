import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import * as v from 'valibot';

// cspell:words magick

import type {
  MissingToolchain,
  ProjectToolchainsView,
  ToolchainsView,
  ToolchainVersionView,
  ToolchainView,
} from '@shared/validation/Toolchains';
import {
  ProjectToolchainsInputSchema,
  ToolchainPatchSchema,
  VersionAddInputSchema,
} from '@shared/validation/Toolchains';

import { TooltipProvider } from '@/components/ui/Tooltip';
import { DebounceDelay } from '@/lib/useDebounced';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { useToolchainsSocket } from './api/useToolchainsSocket';

/*
 * A small in-memory hub for the Toolchains screens' flow tests. The network is mocked at the HTTP
 * boundary (the injected fetch and socket), so the screens' real request and cache code runs. It
 * refuses what the hub refuses (server/modules/toolchains/settings.ts): switching off a toolchain
 * a project picks (409 toolchainInUse), a version the vendor does not list (400 versionNotFound),
 * a repeat (409 versionAlreadyAllowed), a version check that answers what an add would find
 * (found, notFound, unverified) and saves nothing, removing a version a project picks (409 versionInUse),
 * removing files a running session holds (409 versionHeld), and a pick of a version that is not
 * allowed (409 versionNotAllowed).
 */

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const stamp = '2026-11-01T12:00:00.000Z';
const MB = 1024 * 1024;
/** Like the hub's: a restarted hub's installRevision starts at its start time in ms. */
const hubStartedAt = Date.parse('2026-11-01T08:00:00.000Z');

export const versionOf = (
  version: string,
  extra: Partial<ToolchainVersionView> = {},
): ToolchainVersionView => ({
  version,
  allowed: true,
  verified: true,
  state: 'notInstalled',
  diskBytes: null,
  installedAt: null,
  failure: null,
  usedBy: [],
  ...extra,
});

export const installed = (version: string, megabytes: number): ToolchainVersionView =>
  versionOf(version, {
    state: 'installed',
    diskBytes: megabytes * MB,
    installedAt: '2026-11-04T09:00:00.000Z',
  });

export const toolchainOf = ({
  toolchain,
  label,
  vendor,
  versions,
  enabled = true,
}: {
  readonly toolchain: string;
  readonly label: string;
  readonly vendor: string;
  readonly versions: Array<ToolchainVersionView>;
  readonly enabled?: boolean;
}): ToolchainView => ({
  toolchain,
  label,
  vendor,
  enabled,
  versions,
  diskBytes: versions.reduce((sum, version) => sum + (version.diskBytes ?? 0), 0),
  updatedAt: stamp,
  installRevision: hubStartedAt,
});

const storefront = { projectId: 1, name: 'Storefront' };
const gameServer = { projectId: 2, name: 'Game server' };

/**
 * What the vendors say when a version is checked or added: 1.99.9 is on no release list, and go.dev
 * cannot be asked about 1.23.4 (saved unchecked). Any other version is found.
 */
const notListed = '1.99.9';
const unreachable = '1.23.4';

/** What the page's SSH card reads: the user's switch, servers and log, of which these screens' tests have none. */
const sshCardAnswer = (method: string, path: string): Response | undefined => {
  if (method !== 'GET') {
    return undefined;
  }
  const answers: Record<string, unknown> = {
    '/server-settings': { sshEnabled: false, updatedAt: null },
    '/servers': [],
    '/agents': [],
  };
  if (path.startsWith('/host/commands')) {
    return json({ commands: [], nextBefore: null });
  }
  return path in answers ? json(answers[path]) : undefined;
};

const browserHostsPath = /^\/projects\/\d+\/browser-hosts(?:[/?]|$)/;
const sshCardPath = /^\/(?:server-settings|servers|agents|host\/commands)(?:[/?]|$)/;

/** What Game server's repo is missing: what it needs less what it picks, or the hub's refusal to read it. */
const missingView = (
  needs: ReadonlyArray<MissingToolchain>,
  picks: ProjectToolchainsView['picks'],
  repoUnreadable: boolean,
): Response =>
  repoUnreadable
    ? json(
        { error: "The hub can't read Game server's default branch", code: 'repoUnreadable' },
        409,
      )
    : json({
        projectId: 2,
        commit: 'a'.repeat(40),
        missing: needs.filter((need) => !picks.some((pick) => pick.toolchain === need.toolchain)),
      });

const gateOf = (): {
  readonly hold: () => () => void;
  readonly passed: () => Promise<void>;
} => {
  let closed: Promise<void> | null = null;
  return {
    hold: () => {
      let open = (): void => undefined;
      closed = new Promise<void>((resolve) => {
        open = resolve;
      });
      return () => {
        closed = null;
        open();
      };
    },
    passed: async () => closed ?? undefined,
  };
};

export interface ToolchainsServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  /** Sends one frame down every open socket, as the hub's push would. */
  readonly push: (frame: unknown) => void;
  readonly holdSaves: () => () => void;
  /** Replaces the picks the hub holds for Game server (a push of them follows from the test). */
  readonly setPicks: (next: ProjectToolchainsView['picks']) => void;
  /** The toolchain as the hub now holds it, for a push of the row that changed. */
  readonly rowOf: (toolchain: string) => ToolchainView;
  /** Replaces a version's state in the hub's copy, returning the row to push. */
  readonly setVersion: (
    toolchain: string,
    version: string,
    change: Partial<ToolchainVersionView>,
  ) => ToolchainView;
}

/**
 * Node (on): 22.11.0 installed and picked by Storefront and Game server and held by a running
 * session, 20.18.1 installed and unused. Go (off): 1.22.9. Python (on, no versions yet).
 * Game server picks Node 22.11.0.
 */
export const fakeToolchainsServer = ({
  empty = false,
  needs = [],
  repoUnreadable = false,
}: {
  /** Nothing allowed anywhere: every toolchain on or off with no versions. */
  readonly empty?: boolean;
  /** What Game server's repo needs; the missing list is these less the toolchains it picks. */
  readonly needs?: ReadonlyArray<MissingToolchain>;
  /** The hub cannot read Game server's repo: the missing list answers 409 repoUnreadable. */
  readonly repoUnreadable?: boolean;
} = {}): ToolchainsServer => {
  const requests: Array<Recorded> = [];
  const sockets: Array<SocketLike> = [];
  let toolchains: Array<ToolchainView> = empty
    ? [
        toolchainOf({ toolchain: 'node', label: 'Node.js', vendor: 'nodejs.org', versions: [] }),
        toolchainOf({
          toolchain: 'go',
          label: 'Go',
          vendor: 'go.dev',
          versions: [],
          enabled: false,
        }),
      ]
    : [
        toolchainOf({
          toolchain: 'node',
          label: 'Node.js',
          vendor: 'nodejs.org',
          versions: [
            { ...installed('22.11.0', 213), usedBy: [storefront, gameServer] },
            installed('20.18.1', 198),
            versionOf('23.2.0'),
          ],
        }),
        toolchainOf({
          toolchain: 'go',
          label: 'Go',
          vendor: 'go.dev',
          versions: [versionOf('1.22.9')],
          enabled: false,
        }),
        toolchainOf({
          toolchain: 'python',
          label: 'Python',
          vendor: 'python-build-standalone',
          versions: [],
        }),
      ];
  let picks: ProjectToolchainsView['picks'] = empty
    ? []
    : [{ toolchain: 'node', version: '22.11.0' }];
  const saveGate = gateOf();
  let tick = 0;
  const touch = (): string => {
    tick += 1;
    return `2026-11-02T12:00:${String(tick).padStart(2, '0')}.000Z`;
  };

  const replace = (row: ToolchainView): ToolchainView => {
    toolchains = toolchains.map((held) => (held.toolchain === row.toolchain ? row : held));
    return row;
  };
  const find = (name: string): ToolchainView | undefined =>
    toolchains.find((held) => held.toolchain === name);
  const refuse = (status: number, code: string, error: string): Response =>
    json({ error, code }, status);

  const patch = (name: string, body: unknown): Response => {
    const current = find(name);
    const parsed = v.safeParse(ToolchainPatchSchema, body);
    if (current === undefined || !parsed.success) {
      return json({ error: 'Invalid input', issues: [] }, 400);
    }
    const users = current.versions.flatMap((version) => version.usedBy);
    if (!parsed.output.enabled && users.length > 0) {
      return refuse(
        409,
        'toolchainInUse',
        `${current.label} can't be turned off: Storefront and Game server pick versions of it. Take ${current.label} off their Toolchains tab, then try again.`,
      );
    }
    return json(replace({ ...current, enabled: parsed.output.enabled, updatedAt: touch() }));
  };

  const checkVersion = (name: string, body: unknown): Response => {
    const current = find(name);
    const parsed = v.safeParse(VersionAddInputSchema, body);
    if (current === undefined || !parsed.success) {
      return json({ error: 'Invalid input', issues: [] }, 400);
    }
    const { version } = parsed.output;
    if (current.versions.some((held) => held.version === version)) {
      return refuse(
        409,
        'versionAlreadyAllowed',
        `${current.label} ${version} is already on the list`,
      );
    }
    let status = 'found';
    if (version === notListed) {
      status = 'notFound';
    } else if (version === unreachable) {
      status = 'unverified';
    }
    return json({ status, vendor: current.vendor });
  };

  const addVersion = (name: string, body: unknown): Response => {
    const current = find(name);
    const parsed = v.safeParse(VersionAddInputSchema, body);
    if (current === undefined || !parsed.success) {
      return json({ error: 'Invalid input', issues: [] }, 400);
    }
    const { version } = parsed.output;
    if (current.versions.some((held) => held.version === version)) {
      return refuse(
        409,
        'versionAlreadyAllowed',
        `${current.label} ${version} is already on the list`,
      );
    }
    if (version === notListed) {
      return refuse(
        400,
        'versionNotFound',
        `${current.label} ${version} isn't on ${current.vendor}. Check the number on its release list, then try again; nothing was saved.`,
      );
    }
    const verified = version !== unreachable;
    const row = replace({
      ...current,
      versions: [...current.versions, versionOf(version, { verified })],
      updatedAt: touch(),
    });
    return json({ ...row, checked: { version, verified, vendor: current.vendor } }, 201);
  };

  const versionAction = (name: string, version: string, verb: string, method: string): Response => {
    const current = find(name);
    const held = current?.versions.find((one) => one.version === version);
    if (current === undefined || held === undefined) {
      return json({ error: 'No such version' }, 404);
    }
    const change = (next: Partial<ToolchainVersionView>): ToolchainView =>
      replace({
        ...current,
        versions: current.versions.map((one) => (one === held ? { ...one, ...next } : one)),
        updatedAt: touch(),
        installRevision: current.installRevision + 1,
      });
    if (verb === 'install' && method === 'POST') {
      return json(change({ state: 'installing', failure: null }), 202);
    }
    if (verb === 'files') {
      if (held.version === '22.11.0') {
        return refuse(
          409,
          'versionHeld',
          '1 running session uses Node.js 22.11.0: Storefront lead. Remove its files when it ends.',
        );
      }
      return json(change({ state: 'notInstalled', diskBytes: null, installedAt: null }));
    }
    if (verb === '' && held.usedBy.length > 0) {
      return refuse(409, 'versionInUse', `${current.label} ${version} can't leave the list`);
    }
    if (verb === '') {
      return json(
        replace({
          ...current,
          versions: current.versions.filter((one) => one !== held),
          updatedAt: touch(),
        }),
      );
    }
    return json({ error: `No fake route for ${method} ${verb}` }, 404);
  };

  const putPicks = (body: unknown): Response => {
    const parsed = v.safeParse(ProjectToolchainsInputSchema, body);
    if (!parsed.success) {
      return json({ error: 'Invalid input', issues: [] }, 400);
    }
    const stray = parsed.output.picks.find(
      (pick) =>
        find(pick.toolchain)?.versions.find((one) => one.version === pick.version)?.allowed !==
        true,
    );
    if (stray !== undefined) {
      return refuse(
        409,
        'versionNotAllowed',
        `${stray.toolchain} ${stray.version} is not an allowed version; allow it in Settings › Toolchains first`,
      );
    }
    ({ picks } = parsed.output);
    return json({ projectId: 2, picks });
  };

  /** Game server's own Toolchains routes: its picks, a change of them, and what its repo is missing. */
  const projectAnswer = (method: string, path: string, body: unknown): Response | undefined => {
    if (method === 'GET' && path === '/projects/2/toolchains') {
      return json({ projectId: 2, picks });
    }
    if (method === 'GET' && path === '/projects/2/toolchains/missing') {
      return missingView(needs, picks, repoUnreadable);
    }
    return method === 'PUT' && path === '/projects/2/toolchains' ? putPicks(body) : undefined;
  };

  const answer = (method: string, path: string, body: unknown): Response => {
    const view = /^\/toolchains\/([a-z-]+)$/.exec(path);
    const add = /^\/toolchains\/([a-z-]+)\/(versions|check-version)$/.exec(path);
    const one = /^\/toolchains\/([a-z-]+)\/versions\/([^/]+?)(?:\/(install|files))?$/.exec(path);
    if (method === 'GET' && path === '/toolchains') {
      const all: ToolchainsView = {
        toolchains,
        diskBytes: toolchains.reduce((sum, held) => sum + held.diskBytes, 0),
        imageTools: [
          { tool: 'bun', label: 'Bun', version: '1.4.9', error: null },
          { tool: 'git', label: 'git', version: '2.47.3', error: null },
          { tool: 'curl', label: 'curl', version: null, error: 'curl was not found in the image' },
          { tool: 'magick', label: 'ImageMagick', version: '7.1.1-43', error: null },
        ],
      };
      return json(all);
    }
    if (method === 'GET' && path === '/projects') {
      return json([storefront, gameServer].map(({ projectId, name }) => ({ id: projectId, name })));
    }
    const project = projectAnswer(method, path, body);
    if (project !== undefined) {
      return project;
    }
    if (method === 'PATCH' && view?.[1] !== undefined) {
      return patch(view[1], body);
    }
    if (method === 'POST' && add?.[1] !== undefined) {
      return (add[2] === 'versions' ? addVersion : checkVersion)(add[1], body);
    }
    if (one?.[1] !== undefined && one[2] !== undefined) {
      return versionAction(one[1], decodeURIComponent(one[2]), one[3] ?? '', method);
    }
    return json({ error: `No fake route for ${method} ${path}` }, 404);
  };

  return {
    requests,
    rowOf: (toolchain) => {
      const row = find(toolchain);
      if (row === undefined) {
        throw new Error(`The fake hub has no toolchain ${toolchain}`);
      }
      return row;
    },
    setVersion: (toolchain, version, change) => {
      const current = find(toolchain);
      if (current === undefined) {
        throw new Error(`The fake hub has no toolchain ${toolchain}`);
      }
      return replace({
        ...current,
        versions: current.versions.map((one) =>
          one.version === version ? { ...one, ...change } : one,
        ),
        updatedAt: touch(),
        installRevision: current.installRevision + 1,
      });
    },
    holdSaves: saveGate.hold,
    setPicks: (next) => {
      picks = next;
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
        if (browserHostsPath.test(path)) {
          return json([]);
        }
        // the SSH card's reads are not what these screens' tests assert on
        if (!sshCardPath.test(path)) {
          requests.push({ method, path, body });
        }
        if (method === 'PUT' && path === '/projects/2/toolchains') {
          await saveGate.passed();
        }
        return sshCardAnswer(method, path) ?? answer(method, path, body);
      },
    },
  };
};

const ShellSocket = (): null => {
  useToolchainsSocket();
  return null;
};

/** The page under test, wired to `transport` with the shell's toolchains socket, retries off. */
export const ToolchainsHarness = ({
  transport,
  children,
  entry = '/settings/toolchains',
  debounce = 0,
}: {
  readonly transport: Transport;
  readonly children: ReactNode;
  readonly entry?: string;
  /** How long the Add version dialog waits for the field to hold still; a test waits on the answer. */
  readonly debounce?: number | null;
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
          <DebounceDelay.Provider value={debounce}>
            <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
          </DebounceDelay.Provider>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
