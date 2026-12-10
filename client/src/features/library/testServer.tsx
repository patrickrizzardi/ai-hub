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
import { breakdownItems, promptOf, toolCatalog } from './testFixtures';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

/*
 * A small in-memory hub for the Library's flow tests: the network is mocked at the HTTP boundary
 * (the injected fetch), so every request the page makes goes through its real request code and
 * lands here as method, path and JSON body. It answers the way the contracts in shared/validation
 * describe, on a tiny library, and records every request for the tests to read (a path with its
 * query, when it has one). Rules and runbooks follow the project scope of the server's
 * projectItems.ts: a project item takes no roles, is attached to no agent, and every agent of its
 * project gets it; the refusals carry the server's own wording.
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
  verifierLens: null,
  boardAdmin: false,
  boardGrants: [],
  createdAt: stamp,
  updatedAt: stamp,
  roleIds: [],
  ruleIds: [],
  runbookIds: [],
  projectIds: [1],
  groupProjects: [],
  mcpServerIds: [],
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
      gitApprovals: { ...DEFAULT_GIT_APPROVALS },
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

type Handler = (
  library: Library,
  match: RegExpMatchArray,
  body: unknown,
  query: URLSearchParams,
) => Response;

/** The ?projectId= filter of GET /rules and /runbooks: an id, `none` for global, or every item. */
const inProject = (query: URLSearchParams, row: Rule | Runbook): boolean => {
  const asked = query.get('projectId');
  if (asked === null) {
    return true;
  }
  return row.projectId === (asked === 'none' ? null : Number(asked));
};

interface ItemWrite {
  name: string;
  description: string;
  content: string;
  roleIds: Array<number>;
  projectId?: number | null;
  trigger?: Rule['trigger'];
}

/**
 * The refusal the server gives a rule or runbook write that would link a project item
 * (projectItems.ts assertProjectItem), or null when the write may go ahead.
 */
const projectRefusal = (
  library: Library,
  kind: 'rule' | 'runbook',
  itemId: number | null,
  { projectId, roleIds }: { projectId: number | null; roleIds: ReadonlyArray<number> },
): Response | null => {
  if (projectId === null) {
    return null;
  }
  if (!library.projects.some((project) => project.id === projectId)) {
    return json({ error: 'No such project' }, 404);
  }
  if (roleIds.length > 0) {
    return json(
      {
        error: `A project ${kind} takes no roles: it reaches every session in its project by itself. Save it with no roles.`,
      },
      409,
    );
  }
  const linked = library.agents.filter((row) =>
    (kind === 'rule'
      ? [...row.ruleIds, ...row.excludedRuleIds]
      : [...row.runbookIds, ...row.excludedRunbookIds]
    ).includes(itemId ?? -1),
  ).length;
  return linked === 0
    ? null
    : json(
        {
          error: `This ${kind} is attached to or excluded by ${linked === 1 ? 'an agent' : `${linked} agents`}. Detach it from them first: a project ${kind} cannot be attached to or excluded from an agent.`,
        },
        409,
      );
};

/** POST and PUT of rules or runbooks: a create keeps the body's project (global when left out), an update keeps the item's when left out. */
const itemWriteRoutes = (kind: 'rules' | 'runbooks'): Array<[string, RegExp, Handler]> => {
  const one = kind === 'rules' ? 'rule' : 'runbook';
  const rows = (library: Library): Array<Rule | Runbook> => library[kind];
  const store = (library: Library, next: Array<Rule | Runbook>): void => {
    if (kind === 'rules') {
      library.rules = next as Array<Rule>;
    } else {
      library.runbooks = next;
    }
  };
  return [
    [
      'POST',
      new RegExp(`^/${kind}$`),
      (library, _match, body) => {
        const write = body as ItemWrite;
        const projectId = write.projectId ?? null;
        const refused = projectRefusal(library, one, null, { projectId, roleIds: write.roleIds });
        if (refused !== null) {
          return refused;
        }
        const id = Math.max(0, ...rows(library).map((row) => row.id)) + 1;
        const { trigger, ...runbook } = {
          ...rule(id, write.name, write.roleIds, write.trigger ?? { by: 'ALWAYS' }),
          description: write.description,
          content: write.content,
          projectId,
        };
        const created: Rule | Runbook = kind === 'rules' ? { ...runbook, trigger } : runbook;
        store(library, [...rows(library), created]);
        return json({ ...created, agentCount: gettersOf(library, created).length }, 201);
      },
    ],
    [
      'PUT',
      new RegExp(`^/${kind}/(\\d+)$`),
      (library, match, body) => {
        const current = itemOf(rows(library), match);
        const write = body as ItemWrite;
        const projectId = write.projectId === undefined ? current.projectId : write.projectId;
        const refused = projectRefusal(library, one, current.id, {
          projectId,
          roleIds: write.roleIds,
        });
        if (refused !== null) {
          return refused;
        }
        const saved = { ...current, ...write, projectId, updatedAt: later(current.updatedAt) };
        store(
          library,
          rows(library).map((row) => (row.id === current.id ? saved : row)),
        );
        return json({ ...saved, agentCount: gettersOf(library, saved).length });
      },
    ],
  ];
};

const later = (at: string): string => new Date(Date.parse(at) + 1_000).toISOString();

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
  const { projectId } = item;
  if (projectId !== null) {
    return library.agents
      .filter((row) => row.projectIds.includes(projectId))
      .map((row) => ({ id: row.id, name: row.name, byHand: false, viaRoles: [] }));
  }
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
  ...itemWriteRoutes('rules'),
  ...itemWriteRoutes('runbooks'),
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
    (library, _match, _body, query) =>
      json(
        library.rules
          .filter((row) => inProject(query, row))
          .map((row) => ({ ...row, agentCount: gettersOf(library, row).length })),
      ),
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
    (library, _match, _body, query) =>
      json(
        library.runbooks
          .filter((row) => inProject(query, row))
          .map((row) => ({ ...row, agentCount: gettersOf(library, row).length })),
      ),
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
  ['GET', /^\/tools$/, () => json(toolCatalog)],
  // the Tools tab's Server access group: SSH off, no servers, no grant
  ['GET', /^\/server-settings$/, () => json({ sshEnabled: false, updatedAt: null })],
  ['GET', /^\/servers$/, () => json([])],
  ['GET', /^\/agents\/\d+\/ssh-access$/, () => json({ base: null, layer: null })],
  [
    'GET',
    /^\/agents\/(\d+)\/ssh-request-setting$/,
    (_library, match) =>
      json({
        agentId: Number(match[1]),
        canAsk: true,
        optedOutAt: null,
        unavailable: 'sshSwitchOff',
        withdrawnRequestIds: [],
      }),
  ],
  ['GET', /^\/library-changes$/, () => json([])],
  // the Inbox's scheduled jobs' reports: none
  ['GET', /^\/scheduled-runs\/inbox$/, () => json([])],
  ['GET', /^\/projects$/, (library) => json(library.projects)],
  // the shell's backup banner reads this on every page; a caller who is not the hub admin gets 403,
  // which the client does not retry (a 404 is retried after a real second)
  ['GET', /^\/backup$/, () => json({ error: 'Not allowed' }, 403)],
  // the Board tab's verifier lens says whether the org's list allows the agent
  ['GET', /^\/org\/verifiers$/, () => json({ verifierAgentIds: [], updatedAt: null })],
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
    requests.push({ method, path: `${path}${url.search}`, body });
    for (const [routeMethod, pattern, handler] of routes) {
      const match = path.match(pattern);
      if (routeMethod === method && match !== null) {
        return handler(library, match, body, url.searchParams);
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
