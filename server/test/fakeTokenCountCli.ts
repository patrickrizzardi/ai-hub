import { mock } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';

const CLI_PREFIX_TOKENS = 20;

export interface TokenCounters {
  prompt?: (text: string) => number | Promise<number>;
  tools?: (tools: Array<string>) => number | Promise<number>;
  hubTools?: (descriptions: Array<string>) => number | Promise<number>;
}

interface RegisteredTools {
  instance?: { _registeredTools?: Record<string, { description?: string }> };
}

const oneTokenPerCharacter = (text: string): number => text.length;

const oneTokenPerTool = (tools: Array<string>): number => tools.length;

const oneTokenForTheHubTools = (): number => 1;

const hubToolDescriptions = (mcpServers: unknown): Array<string> => {
  if (typeof mcpServers !== 'object' || mcpServers === null) return [];
  return Object.values(mcpServers as Record<string, RegisteredTools>).flatMap((server) =>
    Object.values(server.instance?._registeredTools ?? {}).map((tool) => tool.description ?? ''),
  );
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
  const hubDescriptions = hubToolDescriptions(session.mcpServers);
  if (hubDescriptions.length > 0) {
    rows.push({
      id: 'mcp_tools',
      tokens: await (counters.hubTools ?? oneTokenForTheHubTools)(hubDescriptions),
    });
  }
  return rows;
};

type Startup = (input: { options: MeteredSession }) => Promise<unknown>;

const fakeTokenCountStartup =
  (counters: TokenCounters = {}): Startup =>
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

export const useTokenCountCli = async (counters: TokenCounters = {}): Promise<void> => {
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: fakeTokenCountStartup(counters),
  }));
};
