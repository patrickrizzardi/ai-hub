import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, OrgAgentEntry, OrgChartEntry, OrgLineEntry, OrgSeatEntry } from './contract';
import type { OrgLineKind } from '../../../../shared/validation/Org';
import { escapePromptText } from '../../notes/promptText';

/*
 * view_org: the caller's user's org chart, read only, for an agent unsure how agents reach each
 * other. With no agentId it lists every seat, every line with its switches and the seats that
 * report to the owner. With an agentId it shows that agent's place: who may dispatch it, whom it
 * may dispatch and consult, its hub tools, and the text a session of it started now receives about
 * its lines, read by the same functions a session start uses (sessions/hubOrg.ts). Granted by
 * attaching it to the agent (shared/validation/Claude.ts attachedHubTools). Changes nothing.
 */

export const VIEW_ORG_DESCRIPTION =
  "Read the org chart (read-only): the agents' seats, the lines (who may dispatch whom, who may consult whom, with each line's switches) and who reports to the owner. With an agentId it shows that agent's place instead: who may dispatch it, whom it may dispatch and consult, its hub tools, and the text its sessions receive about their lines. An agentId that is none of the owner's agents is refused. To propose changes to the chart, use write_org.";

const inputSchema = {
  agentId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('An agent id as the chart lists it; leave out for the whole chart'),
};

const seatText = ({ name, agentId, description }: OrgSeatEntry): string =>
  `${escapePromptText(name)} (agentId ${agentId})${description === null ? '' : `: ${escapePromptText(description)}`}`;

const ARROW_IN_VIEW_ORG: Readonly<Record<OrgLineKind, string>> = {
  delegate: '->',
  consult: '<->',
  observe: '->',
};

const switchesOf = (line: OrgLineEntry): Array<string> =>
  line.kind === 'delegate'
    ? [
        ...(line.backBrief ? ['back brief on'] : []),
        ...(line.closingChecklist ? ['closing checklist on'] : []),
        ...(line.maxRunning === null ? [] : [`max running ${line.maxRunning}`]),
      ]
    : [];

const lineText = (line: OrgLineEntry): string => {
  const arrow = ARROW_IN_VIEW_ORG[line.kind];
  const switches = switchesOf(line);
  const kind = switches.length === 0 ? line.kind : `${line.kind}; ${switches.join(', ')}`;
  return `- ${escapePromptText(line.from.name)} (agentId ${line.from.agentId}) ${arrow} ${escapePromptText(line.to.name)} (agentId ${line.to.agentId}) (${kind})`;
};

const listed = (seats: Array<OrgSeatEntry>): Array<string> =>
  seats.length === 0 ? ['- none'] : seats.map((seat) => `- ${seatText(seat)}`);

const chartText = ({ seats, lines, reportsToOwner }: OrgChartEntry): string =>
  [
    'Seats:',
    ...listed(seats),
    '',
    "Lines (-> delegate: the left agent may dispatch the right one; <-> consult: either may ask the other; -> observe: the left agent reads the right one's sessions and may send suggestions into them, nothing more):",
    ...(lines.length === 0 ? ['- none'] : lines.map(lineText)),
    '',
    'Report to the owner:',
    ...listed(reportsToOwner),
    '',
    "Call view_org again with an agentId to see that agent's place in detail and the text its sessions receive about their lines.",
  ].join('\n');

const agentText = (agent: OrgAgentEntry): string =>
  [
    seatText(agent),
    ...(agent.seated
      ? [
          '',
          'May be dispatched by:',
          ...listed(agent.dispatchedBy),
          '',
          'May dispatch:',
          ...listed(agent.dispatches),
          '',
          'Consults, or is consulted by:',
          ...listed(agent.consults),
        ]
      : ['', 'It has no seat in the org chart, so no agent may dispatch or consult it.']),
    '',
    `Hub tools: ${agent.granted.length === 0 ? 'none' : agent.granted.join(', ')}`,
    '',
    ...(agent.lineContext.length === 0
      ? ['A session of it receives no text about its lines.']
      : [
          'What a session of it started now receives about its lines, block by block:',
          ...agent.lineContext.flatMap(({ title, text }) => ['', `## ${title}`, '', text]),
        ]),
  ].join('\n');

export const viewOrgTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'view_org',
    VIEW_ORG_DESCRIPTION,
    inputSchema,
    async ({ agentId }) => {
      try {
        return toolText(
          agentId === undefined
            ? chartText(await ops.orgChart())
            : agentText(await ops.orgAgent(agentId)),
        );
      } catch (error) {
        return failure('View refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
