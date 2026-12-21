import { describe, expect, test } from 'bun:test';
import type { HubOps, ToolText } from './contract';
import { readLibraryChangeTool } from './libraryChanges';
import { readRunbookTool } from './readRunbook';

const OVER_100_KB_CONTENT = Array.from(
  { length: 3000 },
  (_, lineNumber) => `Step ${lineNumber}: run "check" — résumé → done ✓ \\ "quoted" end`,
)
  .concat('FINAL LINE')
  .join('\n');

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const callWith = async (
  definition: { handler: (input: never, extra: never) => Promise<unknown> },
  input: Record<string, unknown>,
): Promise<string> => textOf((await definition.handler(input as never, {} as never)) as ToolText);

const runbook = {
  id: 26,
  name: 'Big runbook',
  description: 'A long one',
  content: OVER_100_KB_CONTENT,
  project: null,
  agents: [],
  roles: [],
};

const change = {
  id: 9,
  kind: 'runbook',
  operation: 'update',
  targetName: 'Big runbook',
  targetId: 26,
  status: 'pending',
  createdAt: 'then',
  decidedAt: null,
  decisionNote: null,
  replacedById: null,
  reason: 'extend it',
  changedFields: ['content'],
  applyError: null,
  authors: [],
  clash: null,
  blocker: null,
  stale: false,
  proposed: { content: OVER_100_KB_CONTENT },
};

const ops = {
  libraryRunbook: async () => runbook,
  readLibraryChange: async () => [change],
} as unknown as HubOps;

describe('Medium: a size cap cutting a runbook over 100 KB short in the Library read tools', () => {
  test('read_runbook ends with the stored content, byte for byte', async () => {
    expect(new TextEncoder().encode(OVER_100_KB_CONTENT).length).toBeGreaterThan(100 * 1024);
    const answer = await callWith(readRunbookTool(ops), { runbookId: 26 });
    expect(answer.endsWith(OVER_100_KB_CONTENT)).toBe(true);
  });

  test('read_library_change carries the proposed content, byte for byte', async () => {
    const answer = await callWith(readLibraryChangeTool(ops), { changeId: 9 });
    expect(answer).toContain(JSON.stringify(OVER_100_KB_CONTENT));
  });
});
