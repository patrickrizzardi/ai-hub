import { expect, test } from 'bun:test';
import type { HubOps, OrgChartEntry, ToolText } from './contract';
import { viewOrgTool } from './viewOrg';

const seat = (agentId: number, name: string) => ({ agentId, name, description: null });

const chart: OrgChartEntry = {
  seats: [seat(1, 'Planner'), seat(2, 'Reviewer')],
  lines: [
    {
      kind: 'observe',
      from: { agentId: 2, name: 'Reviewer' },
      to: { agentId: 1, name: 'Planner' },
      backBrief: false,
      closingChecklist: true,
      maxRunning: null,
    },
  ],
  reportsToOwner: [],
};

// Bug: view_org printed an observe line as "<->" (a two-way consult) and with the delegate-only
// "closing checklist on" switch, so an agent read a one-way watch as a mutual one with switches
// it does not have. Tier: Medium (the text agents plan their reach from).
test('view_org shows an observe line one-way, with no delegate switches, and says what it is', async () => {
  const ops = { orgChart: async () => chart } as unknown as HubOps;
  const result = (await viewOrgTool(ops).handler({ agentId: undefined }, {} as never)) as ToolText;
  const text = result.content.map((part) => part.text).join('\n');
  expect(text).toContain('- Reviewer (agentId 2) -> Planner (agentId 1) (observe)');
  expect(text).toContain('-> observe: the left agent reads the right one');
});
