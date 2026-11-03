import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { Transport } from './api/http';
import { TransportProvider } from './api/http';
import type { Agent, AgentDetailView, ItemAgent, Project, Role, Rule, Runbook } from './api/types';
import type { HubToolName } from '@shared/validation/Claude';
import { LibraryPage } from './LibraryPage';

/*
 * A small in-memory hub for the Library's flow tests: the network is mocked at the HTTP boundary
 * (the injected fetch), so every request the page makes goes through its real request code and
 * lands here as method, path and JSON body. It answers the way the contracts in shared/validation
 * describe, on a tiny library, and records every request for the tests to read.
 */

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const stamp = '2026-10-29T12:00:00.000Z';

const agent = (id: number, name: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  userId: 1,
  name,
  description: null,
  live: false,
  promptTokens: 1300,
  promptComplete: true,
  definition: `You are ${name}.`,
  defaultModel: 'opus',
  defaultEffort: 'high',
  tools: ['Read'],
  definitionTokens: 400,
  toolsTokens: 900,
  defaultWatch: 'task',
  boardScope: 'reach',
  boardGrants: [],
  createdAt: stamp,
  updatedAt: stamp,
  roleIds: [],
  ruleIds: [],
  runbookIds: [],
  projectIds: [1],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  ...extra,
});

const rule = (
  id: number,
  name: string,
  roleIds: Array<number>,
  trigger: Rule['trigger'],
): Rule => ({
  id,
  userId: 1,
  projectId: null,
  name,
  description: `Applies when ${name}`,
  content: `# ${name}`,
  trigger,
  headerTokens: 20,
  contentTokens: 600,
  createdAt: stamp,
  updatedAt: stamp,
  roleIds,
  agentCount: 0,
});

export const makeLibrary = (): {
  agents: Array<Agent>;
  rules: Array<Rule>;
  runbooks: Array<Runbook>;
  roles: Array<Role>;
  projects: Array<Project>;
  /** The hub tools each agent is granted, by agent id. */
  grantedHubTools: Record<number, Array<HubToolName>>;
} => ({
  grantedHubTools: { 1: ['mcp__hub__dispatch_agent'] },
  agents: [
    agent(1, 'executor', { ruleIds: [101] }),
    agent(2, 'recon', { defaultModel: 'sonnet', defaultEffort: 'medium' }),
    agent(3, 'planner', { roleIds: [10] }),
  ],
  rules: [
    rule(100, 'testing', [10], { by: 'GLOB', globs: ['**/*.test.ts'] }),
    rule(101, 'reporting', [], { by: 'ALWAYS' }),
  ],
  runbooks: [
    {
      id: 200,
      userId: 1,
      projectId: null,
      name: 'release-checklist',
      description: 'Steps to cut and verify a release',
      content: '1. Confirm main is green.',
      headerTokens: 140,
      contentTokens: 1200,
      createdAt: stamp,
      updatedAt: stamp,
      roleIds: [],
      agentCount: 0,
    },
  ],
  roles: [
    { id: 10, userId: 1, name: 'engineering', createdAt: stamp, updatedAt: stamp },
    { id: 11, userId: 1, name: 'platform', createdAt: stamp, updatedAt: stamp },
  ],
  projects: [
    {
      id: 1,
      accountId: 1,
      name: 'ai-hub',
      description: 'The hub itself',
      githubUrl: 'https://github.com/patrick/ai-hub',
      workspacePath: '/workspaces/ai-hub',
      status: 'ready',
      failure: null,
      createdAt: stamp,
      updatedAt: stamp,
    },
  ],
});

type Library = ReturnType<typeof makeLibrary>;

const totals = { upFront: 0, onDemand: 0, complete: true };

/** An agent's Rules tab as the server groups it: via each role, by hand, then the rest. */
const ruleGroups = (library: Library, row: Agent): AgentDetailView['rules']['groups'] => {
  const roles = library.roles.filter((role) => row.roleIds.includes(role.id));
  const placed = new Set<number>();
  const item = (target: Rule): AgentDetailView['rules']['groups'][number]['items'][number] => ({
    id: target.id,
    name: target.name,
    tokens: target.contentTokens,
    trigger: target.trigger.by,
    description: target.description,
    byHand: row.ruleIds.includes(target.id),
    excluded: row.excludedRuleIds.includes(target.id),
    attached:
      row.ruleIds.includes(target.id) ||
      (roles.some((role) => target.roleIds.includes(role.id)) &&
        !row.excludedRuleIds.includes(target.id)),
    alsoRoleIds: [],
  });
  const via = roles.map((role) => {
    const items = library.rules.filter(
      (target) => !placed.has(target.id) && target.roleIds.includes(role.id),
    );
    items.forEach((target) => placed.add(target.id));
    return { kind: 'via' as const, role: { id: role.id, name: role.name }, items: items.map(item) };
  });
  const hand = library.rules.filter(
    (target) => !placed.has(target.id) && row.ruleIds.includes(target.id),
  );
  hand.forEach((target) => placed.add(target.id));
  const rest = library.rules.filter((target) => !placed.has(target.id));
  return [
    ...via,
    ...(hand.length > 0 ? [{ kind: 'hand' as const, role: null, items: hand.map(item) }] : []),
    ...(rest.length > 0 ? [{ kind: 'available' as const, role: null, items: rest.map(item) }] : []),
  ];
};

/**
 * An agent's prompt budget as the server measures it: four items in request order, of which the
 * CLI writes two. `promptOf` serves the text behind the same items, so the two reads agree.
 */
const breakdownItems = (row: Agent): AgentDetailView['contextBreakdown']['items'] => [
  { kind: 'tools', label: 'Tools', tokens: 900, runningTokens: 900, note: 'The tool schemas.' },
  {
    kind: 'cli',
    label: 'Claude Code system line',
    tokens: 28,
    runningTokens: 928,
    note: 'The CLI’s own system line, plus a fixed overhead every real request carries.',
  },
  {
    kind: 'agent',
    label: 'Agent definition',
    tokens: row.definitionTokens ?? 400,
    runningTokens: 928 + (row.definitionTokens ?? 400),
  },
  {
    kind: 'environment',
    label: 'Environment',
    tokens: 300,
    runningTokens: 1628,
    note: 'Counted for the default model; the real block differs by a few tokens.',
  },
];

/** The text behind each of `breakdownItems`, as GET /agents/:id/prompt answers it. */
const promptOf = (row: Agent): unknown => ({
  items: breakdownItems(row).map(({ kind, label, tokens, note }) => ({
    kind,
    label,
    tokens,
    text: {
      tools: row.tools.join('\n'),
      cli: null,
      agent: `<agent-definition>\n${row.definition}\n</agent-definition>`,
      environment: null,
    }[kind as 'tools' | 'cli' | 'agent' | 'environment'],
    ...(note === undefined ? {} : { note: kind === 'tools' ? 'Only the names are shown.' : note }),
  })),
});

const detailOf = (library: Library, row: Agent): AgentDetailView => ({
  ...row,
  roles: library.roles
    .filter((role) => row.roleIds.includes(role.id))
    .map(({ id, name }) => ({ id, name })),
  contextBreakdown: {
    upFrontTokens: 1628,
    complete: true,
    items: breakdownItems(row),
    onDemand: { tokens: 0, complete: true, rules: [] },
    perUse: [],
    lineContext: [],
  },
  rules: { groups: ruleGroups(library, row), attachedCount: 0, totals },
  runbooks: { groups: [], attachedCount: 0, totals },
  grantedHubTools: library.grantedHubTools[row.id] ?? [],
});

interface Changes {
  defaultModel?: Agent['defaultModel'];
  tools?: { add: Array<string>; remove: Array<string> };
  roles?: { add: Array<number>; remove: Array<number> };
}

/** The bulk request applied to one agent, as PUT /agents/bulk does to each. */
const applyBulk = (row: Agent, changes: Changes): Agent => ({
  ...row,
  defaultModel: changes.defaultModel ?? row.defaultModel,
  tools: [
    ...new Set([
      ...row.tools.filter((tool) => !(changes.tools?.remove ?? []).includes(tool)),
      ...(changes.tools?.add ?? []),
    ]),
  ].sort(),
  roleIds: [
    ...new Set([
      ...row.roleIds.filter((id) => !(changes.roles?.remove ?? []).includes(id)),
      ...(changes.roles?.add ?? []),
    ]),
  ],
});

const previewOf = (library: Library, ids: Array<number>, changes: Changes): unknown => ({
  agents: library.agents
    .filter((row) => ids.includes(row.id))
    .map((row) => ({
      agent: { id: row.id, name: row.name },
      changes: [
        ...(changes.defaultModel !== undefined && changes.defaultModel !== row.defaultModel
          ? [
              {
                kind: 'setting',
                field: 'defaultModel',
                from: row.defaultModel,
                to: changes.defaultModel,
              },
            ]
          : []),
        ...(changes.tools?.add ?? [])
          .filter((tool) => !row.tools.includes(tool))
          .map((name) => ({ kind: 'tool', change: 'gain', name })),
      ],
      delta: totals,
    })),
});

const json = (body: unknown, status = 200): Response =>
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

type Handler = (library: Library, match: RegExpMatchArray, body: unknown) => Response;

const id = (match: RegExpMatchArray): number => Number(match[1]);

const itemOf = <Item extends Rule | Runbook>(rows: Array<Item>, match: RegExpMatchArray): Item => {
  const row = rows.find((candidate) => candidate.id === id(match));
  if (row === undefined) {
    throw new Error(`The test server has no item ${id(match)}`);
  }
  return row;
};

/**
 * The agents that get a rule or runbook, as GET /rules/:id/agents answers: by hand, or through a
 * role they share with it and have not excluded. The stand-in for the server's resolver.
 */
const gettersOf = (library: Library, item: Rule | Runbook): Array<ItemAgent> => {
  const isRule = 'trigger' in item;
  return library.agents.flatMap((row) => {
    const byHand = (isRule ? row.ruleIds : row.runbookIds).includes(item.id);
    const excluded = (isRule ? row.excludedRuleIds : row.excludedRunbookIds).includes(item.id);
    const viaRoles = library.roles
      .filter((role) => row.roleIds.includes(role.id) && item.roleIds.includes(role.id))
      .map(({ id: roleId, name }) => ({ id: roleId, name }));
    return byHand || (viaRoles.length > 0 && !excluded)
      ? [{ id: row.id, name: row.name, byHand, viaRoles }]
      : [];
  });
};

interface RoleBulkRequest {
  ids: Array<number>;
  roles: { add: Array<number>; remove: Array<number> };
}

/** The rows with the request's roles added and removed on the ids it names. */
const withRoles = <Row extends Rule | Runbook>(
  rows: Array<Row>,
  request: RoleBulkRequest,
): Array<Row> =>
  rows.map((row) =>
    request.ids.includes(row.id)
      ? {
          ...row,
          roleIds: [
            ...new Set([
              ...row.roleIds.filter((roleId) => !request.roles.remove.includes(roleId)),
              ...request.roles.add,
            ]),
          ].sort((a, b) => a - b),
        }
      : row,
  );

/** The roles-only bulk edit of rules or runbooks, as PUT /<kind>/bulk and its preview answer it. */
const roleBulkRoutes = (kind: 'rules' | 'runbooks'): Array<[string, RegExp, Handler]> => [
  [
    'POST',
    new RegExp(`^/${kind}/bulk/preview$`),
    (library, _match, body) => {
      const request = body as RoleBulkRequest;
      return json({
        items: library[kind]
          .filter((row) => request.ids.includes(row.id))
          .map((row) => ({
            item: { id: row.id, name: row.name },
            changes: request.roles.add
              .filter((roleId) => !row.roleIds.includes(roleId))
              .map((roleId) => ({
                change: 'gain',
                role: library.roles.find((role) => role.id === roleId),
                agents: library.agents
                  .filter((candidate) => candidate.roleIds.includes(roleId))
                  .map((candidate) => ({
                    agent: { id: candidate.id, name: candidate.name },
                    delta: { upFront: 600, onDemand: 0, complete: true },
                  })),
              })),
          })),
      });
    },
  ],
  [
    'PUT',
    new RegExp(`^/${kind}/bulk$`),
    (library, _match, body) => {
      const request = body as RoleBulkRequest;
      if (kind === 'rules') {
        library.rules = withRoles(library.rules, request);
      } else {
        library.runbooks = withRoles(library.runbooks, request);
      }
      return json({ [kind]: library[kind].filter((row) => request.ids.includes(row.id)) });
    },
  ],
];

const routes: Array<[string, RegExp, Handler]> = [
  ...roleBulkRoutes('rules'),
  ...roleBulkRoutes('runbooks'),
  ['GET', /^\/agents$/, (library) => json(library.agents)],
  [
    'GET',
    /^\/agents\/(\d+)$/,
    (library, match) => {
      const row = library.agents.find((candidate) => candidate.id === id(match));
      return row === undefined ? json({ error: 'Not found' }, 404) : json(detailOf(library, row));
    },
  ],
  [
    'GET',
    /^\/agents\/(\d+)\/prompt$/,
    (library, match) => {
      const row = library.agents.find((candidate) => candidate.id === id(match));
      return row === undefined ? json({ error: 'Not found' }, 404) : json(promptOf(row));
    },
  ],
  [
    'POST',
    /^\/agents$/,
    (library, _match, body) => {
      const fields = body as Partial<Agent> & { name: string };
      const created = agent(Math.max(0, ...library.agents.map((row) => row.id)) + 1, fields.name, {
        ...fields,
        definitionTokens: null,
      });
      library.agents.push(created);
      return json(created, 201);
    },
  ],
  [
    'DELETE',
    /^\/agents\/(\d+)$/,
    (library, match) => {
      library.agents = library.agents.filter((row) => row.id !== id(match));
      return json(null, 204);
    },
  ],
  [
    'PUT',
    /^\/agents\/(\d+)$/,
    (library, match, body) => {
      const index = library.agents.findIndex((candidate) => candidate.id === id(match));
      const current = library.agents[index];
      if (current === undefined) {
        return json({ error: 'Not found' }, 404);
      }
      const saved = { ...current, ...(body as Partial<Agent>), definitionTokens: null };
      library.agents[index] = saved;
      return json(saved);
    },
  ],
  [
    'POST',
    /^\/agents\/bulk\/preview$/,
    (library, _match, body) => {
      const request = body as { agentIds: Array<number>; changes: Changes };
      return json(previewOf(library, request.agentIds, request.changes));
    },
  ],
  [
    'PUT',
    /^\/agents\/bulk$/,
    (library, _match, body) => {
      const request = body as { agentIds: Array<number>; changes: Changes };
      library.agents = library.agents.map((row) =>
        request.agentIds.includes(row.id) ? applyBulk(row, request.changes) : row,
      );
      return json({ agents: library.agents.filter((row) => request.agentIds.includes(row.id)) });
    },
  ],
  [
    'GET',
    /^\/rules$/,
    (library) =>
      json(library.rules.map((row) => ({ ...row, agentCount: gettersOf(library, row).length }))),
  ],
  [
    'GET',
    /^\/rules\/(\d+)\/agents$/,
    (library, match) => json(gettersOf(library, itemOf(library.rules, match))),
  ],
  [
    'DELETE',
    /^\/rules\/(\d+)$/,
    (library, match) => {
      library.rules = library.rules.filter((row) => row.id !== id(match));
      library.agents = library.agents.map((row) => ({
        ...row,
        ruleIds: row.ruleIds.filter((ruleId) => ruleId !== id(match)),
      }));
      return json(null, 204);
    },
  ],
  [
    'GET',
    /^\/runbooks$/,
    (library) =>
      json(library.runbooks.map((row) => ({ ...row, agentCount: gettersOf(library, row).length }))),
  ],
  [
    'GET',
    /^\/runbooks\/(\d+)\/agents$/,
    (library, match) => json(gettersOf(library, itemOf(library.runbooks, match))),
  ],
  ['GET', /^\/roles$/, (library) => json(library.roles)],
  [
    'GET',
    /^\/roles\/(\d+)\/delete-impact$/,
    (library, match) => {
      const role = library.roles.find((candidate) => candidate.id === id(match));
      const lost = library.rules.filter((target) => target.roleIds.includes(id(match)));
      const agents = library.agents
        .filter((row) => row.roleIds.includes(id(match)))
        .map((row) => ({
          agent: { id: row.id, name: row.name },
          lostRules: lost.map((target) => ({
            id: target.id,
            name: target.name,
            tokens: target.contentTokens,
            trigger: target.trigger.by,
          })),
          lostRunbooks: [],
          delta: { upFront: -600, onDemand: 0, complete: true },
        }));
      return json({ role: { id: role?.id, name: role?.name }, agents });
    },
  ],
  [
    'PUT',
    /^\/roles\/(\d+)$/,
    (library, match, body) => {
      const role = library.roles.find((candidate) => candidate.id === id(match));
      if (role === undefined) {
        return json({ error: 'Not found' }, 404);
      }
      role.name = (body as { name: string }).name;
      return json(role);
    },
  ],
  [
    'DELETE',
    /^\/roles\/(\d+)$/,
    (library, match) => {
      library.roles = library.roles.filter((role) => role.id !== id(match));
      library.agents = library.agents.map((row) => ({
        ...row,
        roleIds: row.roleIds.filter((roleId) => roleId !== id(match)),
      }));
      library.rules = library.rules.map((target) => ({
        ...target,
        roleIds: target.roleIds.filter((roleId) => roleId !== id(match)),
      }));
      return json(null, 204);
    },
  ],
  [
    'GET',
    /^\/tools$/,
    () =>
      json({
        groups: [
          {
            source: 'builtin',
            category: 'files',
            label: 'File access',
            tools: [
              { name: 'Read', label: 'Read', description: 'Read files' },
              { name: 'Edit', label: 'Edit', description: 'Edit files' },
            ],
          },
          {
            source: 'custom',
            category: 'agents',
            label: 'Agent tools',
            tools: [
              {
                name: 'mcp__hub__dispatch_agent',
                label: 'Org Dispatch',
                description: 'Start another agent',
              },
              {
                name: 'mcp__hub__stop_agent',
                label: 'Org Stop',
                description: 'Stop a running agent',
              },
            ],
          },
          {
            source: 'custom',
            category: 'board',
            label: 'Task board',
            tools: [
              { name: 'mcp__hub__move_task', label: 'Board Move Task', description: 'Move a card' },
              { name: 'mcp__hub__read_board', label: 'Board Read', description: 'List the cards' },
              { name: 'mcp__hub__read_task', label: 'Board Read Task', description: 'Read a card' },
            ],
          },
          {
            source: 'custom',
            category: 'library',
            label: 'Library tools',
            tools: [
              { name: 'mcp__hub__view_org', label: 'Org View', description: 'Read the org chart' },
            ],
          },
        ],
      }),
  ],
  ['GET', /^\/projects$/, (library) => json(library.projects)],
];

/** A transport whose fetch answers from `library` and records each request. */
export const fakeServer = (
  library: Library = makeLibrary(),
): { transport: Transport; requests: Array<Recorded>; library: Library } => {
  const requests: Array<Recorded> = [];
  const answer = (input: string, init?: RequestInit): Response => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    for (const [routeMethod, pattern, handler] of routes) {
      const match = path.match(pattern);
      if (routeMethod === method && match !== null) {
        return handler(library, match, body);
      }
    }
    return json({ error: `No fake route for ${method} ${path}` }, 404);
  };
  const transport: Transport = {
    openSocket: null,
    fetch: async (input, init) => {
      // like a real network, the answer arrives on a later tick, never during the call
      await Promise.resolve();
      return answer(input, init);
    },
  };
  return { transport, requests, library };
};

/** The Library page at `entry`, wired to `transport`, with retries off so a failure shows at once. */
export const LibraryHarness = ({
  transport,
  entry,
  children,
}: {
  readonly transport: Transport;
  readonly entry: string;
  /** Rendered beside the page inside the router, for a test that navigates by address. */
  readonly children?: ReactNode;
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
          <MemoryRouter initialEntries={[entry]}>
            <LibraryPage />
            {children}
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
