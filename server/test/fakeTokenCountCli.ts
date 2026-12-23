import { mock } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';

const CLI_PREFIX_TOKENS = 20;

export interface TokenCounters {
  prompt?: (text: string) => number | Promise<number>;
  tools?: (tools: Array<string>) => number | Promise<number>;
  hubTools?: (descriptions: Array<string>) => number | Promise<number>;
}

interface ListedTools {
  tools: Array<{ description?: string }>;
}

interface RegisteredTools {
  instance?: {
    _registeredTools?: Record<string, { description?: string }>;
    server?: {
      _requestHandlers?: Map<string, (request: unknown, extra: unknown) => Promise<ListedTools>>;
    };
  };
}

const oneTokenPerCharacter = (text: string): number => text.length;

const oneTokenPerTool = (tools: Array<string>): number => tools.length;

const oneTokenForTheHubTools = (): number => 1;

const hubToolDescriptions = async (mcpServers: unknown): Promise<Array<string>> => {
  if (typeof mcpServers !== 'object' || mcpServers === null) return [];
  const descriptions = await Promise.all(
    Object.values(mcpServers as Record<string, RegisteredTools>).map(async (server) => {
      const registered = Object.values(server.instance?._registeredTools ?? {});
      if (registered.length > 0) return registered.map((tool) => tool.description ?? '');
      const list = server.instance?.server?._requestHandlers?.get('tools/list');
      if (list === undefined) return [];
      return (await list({ method: 'tools/list' }, {})).tools.map((tool) => tool.description ?? '');
    }),
  );
  return descriptions.flat();
};

interface MeteredSession {
  systemPrompt?: unknown;
  tools?: unknown;
  mcpServers?: unknown;
}

const rowsOf = async (
  session: MeteredSession,
  counters: TokenCounters,
): Promise<Array<{ id: string; tokens: number }>> => {
  const rows: Array<{ id: string; tokens: number }> = [];
  if (typeof session.systemPrompt === 'string' && session.systemPrompt !== '') {
    const count = await (counters.prompt ?? oneTokenPerCharacter)(session.systemPrompt);
    rows.push({ id: 'system_prompt', tokens: count + CLI_PREFIX_TOKENS });
  }
  if (Array.isArray(session.tools) && session.tools.length > 0) {
    const names = session.tools as Array<string>;
    rows.push({
      id: 'system_tools',
      tokens: await (counters.tools ?? oneTokenPerTool)(names),
    });
  }
  const hubDescriptions = await hubToolDescriptions(session.mcpServers);
  if (hubDescriptions.length > 0) {
    rows.push({
      id: 'mcp_tools',
      tokens: await (counters.hubTools ?? oneTokenForTheHubTools)(hubDescriptions),
    });
  }
  return rows;
};

type Startup = (input: {
  options: MeteredSession & { spawnClaudeCodeProcess?: unknown };
}) => Promise<unknown>;

type StartupInForce = typeof sdk.startup;

const standInForMeter =
  (counters: TokenCounters): Startup =>
  async ({ options }) =>
    Promise.resolve({
      close: (): undefined => undefined,
      query: (): unknown => ({
        close: (): undefined => undefined,
        getContextUsage: async (): Promise<unknown> => ({
          categories: [
            ...(await rowsOf(options, counters)),
            { id: 'autocompact_buffer', tokens: 33_000 },
            { id: 'free_space', tokens: 967_000 },
          ],
        }),
      }),
    });

const delegates = new WeakMap<object, StartupInForce>();

const fakeTokenCountStartup = (
  counters: TokenCounters,
  delegate: StartupInForce,
): StartupInForce => {
  const meter = standInForMeter(counters);
  const startup = (async (input: Parameters<StartupInForce>[0]) =>
    input?.options?.spawnClaudeCodeProcess === undefined
      ? meter({ options: input?.options ?? {} })
      : delegate(input)) as StartupInForce;
  delegates.set(startup, delegate);
  return startup;
};

const startupBelowTheStandIn = (current: StartupInForce): StartupInForce =>
  delegates.get(current) ?? current;

export const useTokenCountCli = async (counters: TokenCounters = {}): Promise<void> => {
  const delegate = startupBelowTheStandIn(sdk.startup);
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: fakeTokenCountStartup(counters, delegate),
  }));
};
