import { join } from 'node:path';
import Project from '../../../database/models/Project';
import type { AgentView } from '../../../../shared/validation/Agent';
import type {
  ContextBreakdown,
  ContextItem,
  OnDemandRule,
} from '../../../../shared/validation/ContextBreakdown';
import { projectsRoot } from '../../projects/workspace';
import { composeSystemPrompt } from '../platformPrompt';
import type { PromptPart } from '../platformPrompt';
import { composeContext } from './composeContext';
import {
  CLI_REQUEST_EXTRA_TOKENS,
  CLI_SYSTEM_LINE_TOKENS,
  ENVIRONMENT_BLOCK_TOKENS,
  HOOK_INJECTION_TOKENS,
  measureFixed,
  SAMPLE_WORKSPACE_ID,
  TOOL_PLACEHOLDER_TOKENS,
} from './contextConstants';
import type { MeasuredTexts } from './contextConstants';
import { isGlobRule } from './globRules';
import { loadContextRows } from './loadContext';
import type { ContextPiece } from './piece';
import { isRelevanceRule } from './relevanceRules';

/*
 * What an agent sends the model before its conversation starts, counted without measuring anything
 * per request. It is built from the same two functions a turn is built from: composeContext
 * (the injected pieces) and composeSystemPrompt (the hub's blocks, the agent's definition, then
 * those pieces, in that order), so the items are the parts a turn sends and cannot drift from
 * them. The text is left out and the counts are put in: stored counts from the rows (a runbook's
 * headerTokens, a rule's contentTokens, an agent's definitionTokens and toolsTokens) plus the
 * constants of contextConstants.ts.
 *
 * Order, as the API request carries it: the tool schemas, then the system prompt (the CLI's own
 * line, then the parts), then the environment block, which the CLI attaches to the first message.
 *
 * A count that is null (not measured yet) leaves the item's tokens null and `complete` false; it
 * is never counted as 0.
 *
 * Rules that are not in the system prompt (GLOB and RELEVANCE) are listed on demand, each with
 * what one injection of it adds.
 */

// The sum of counts that are all present; null when any is missing.
const total = (counts: Array<number | null>): number | null =>
  counts.includes(null) ? null : counts.reduce<number>((sum, n) => sum + (n ?? 0), 0);

type Draft = Omit<ContextItem, 'runningTokens'>;

interface SystemContext {
  // the piece composeContext made for the part; absent for the hub's blocks and the definition
  piece: ContextPiece | undefined;
  agent: Pick<AgentView, 'definitionTokens'>;
  measured: MeasuredTexts;
  // the join to the part before it, 0 for the first part, which follows the CLI's own system line
  // as a block of its own; null while the join is unmeasured
  lead: number | null;
}

// The item for a part of the system prompt.
const systemItem = (part: PromptPart, { piece, agent, measured, lead }: SystemContext): Draft => {
  if (part.source === 'hub') {
    return {
      kind: 'hub',
      label: `Hub: ${part.id}`,
      tokens: total([measured.of(part.text), lead]),
    };
  }
  if (part.source === 'agent') {
    return {
      kind: 'agent',
      label: 'Agent definition',
      tokens: total([agent.definitionTokens, lead]),
    };
  }
  if (piece === undefined) throw new Error(`No piece composed the ${part.source} part`);
  return {
    kind: part.source === 'runbookIndex' ? 'runbooks' : 'rules',
    label: piece.label,
    tokens: total([
      piece.tokens,
      measured.of(piece.fixedText),
      measured.breakTokens === null ? null : piece.joins * measured.breakTokens,
      lead,
    ]),
    entries: piece.entries,
  };
};

const withRunningTotals = (drafts: Array<Draft>): Array<ContextItem> => {
  let running = 0;
  return drafts.map((draft) => {
    running += draft.tokens ?? 0;
    return { ...draft, runningTokens: running };
  });
};

type OnDemandSource = Parameters<typeof isGlobRule>[0] & {
  id: number;
  name: string;
  contentTokens: number | null;
};

// The GLOB rules, then the RELEVANCE rules (the order the hooks are listed in composeContext.ts),
// each by name.
const onDemandRules = (rules: Array<OnDemandSource>): Array<OnDemandRule> => {
  // plain string order, not localeCompare: it must match the order the hooks send in
  const byName = [...rules].sort((a, b) => (a.name < b.name ? -1 : 1));
  const injection = (rule: OnDemandSource): number | null =>
    total([rule.contentTokens, HOOK_INJECTION_TOKENS]);
  return [
    ...byName.filter(isGlobRule).map((rule) => ({
      id: rule.id,
      name: rule.name,
      trigger: 'GLOB' as const,
      globs: rule.trigger.globs,
      tokens: injection(rule),
    })),
    ...byName.filter(isRelevanceRule).map((rule) => ({
      id: rule.id,
      name: rule.name,
      trigger: 'RELEVANCE' as const,
      tokens: injection(rule),
    })),
  ];
};

// The folders a launch of this agent can run in: its attached projects' workspaces, or the typical
// one while it has none.
const workspacePaths = async (agent: AgentView): Promise<Array<string>> => {
  const projects =
    agent.projectIds.length === 0
      ? []
      : await Project.findAll({
          attributes: ['workspacePath'],
          where: { id: agent.projectIds, userId: agent.userId },
        });
  const paths = projects.flatMap(({ workspacePath }) =>
    workspacePath === null ? [] : [workspacePath],
  );
  return paths.length === 0 ? [join(projectsRoot(), SAMPLE_WORKSPACE_ID)] : paths;
};

// The folder's path is in the environment block, so the longest-costing folder is the worst case.
const cwdTokens = (workspaces: Array<string>, measured: MeasuredTexts): number | null => {
  const counts = workspaces.map((path) => measured.of(path));
  return counts.includes(null) ? null : Math.max(...counts.map((n) => n ?? 0));
};

const environmentNote = (agent: AgentView): string =>
  `Counted for the agent's default model (${agent.defaultModel}) and ${
    agent.projectIds.length === 0
      ? 'a project folder like a hub workspace, as the agent has no project yet'
      : "the costliest of the agent's project folders"
  }; the CLI's real block differs by a few tokens with the date and the host.`;

export const buildContextBreakdown = async (agent: AgentView): Promise<ContextBreakdown> => {
  const { runbooks, rules } = await loadContextRows(agent);
  const pieces = composeContext({ runbooks, rules });
  const { parts } = composeSystemPrompt(
    agent.definition,
    pieces.map((piece) => piece.part),
  );

  const workspaces = await workspacePaths(agent);
  const measured = await measureFixed([
    ...workspaces,
    ...parts.flatMap((part) => {
      if (part.source === 'hub') return [part.text];
      const piece = pieces.find((candidate) => candidate.part === part);
      return piece === undefined ? [] : [piece.fixedText];
    }),
  ]);

  const tools: Array<Draft> =
    agent.tools.length === 0
      ? []
      : [
          {
            kind: 'tools',
            label: 'Tools',
            tokens: total([agent.toolsTokens, TOOL_PLACEHOLDER_TOKENS]),
            note: 'The tool schemas, with the placeholder tool the CLI adds whenever an agent has tools.',
          },
        ];
  const system = parts.map((part, i) =>
    systemItem(part, {
      piece: pieces.find((piece) => piece.part === part),
      agent,
      measured,
      lead: i === 0 ? 0 : measured.breakTokens,
    }),
  );
  const environment: Draft = {
    kind: 'environment',
    label: 'Environment',
    tokens: total([ENVIRONMENT_BLOCK_TOKENS[agent.defaultModel], cwdTokens(workspaces, measured)]),
    note: environmentNote(agent),
  };

  const items = withRunningTotals([
    ...tools,
    {
      kind: 'cli',
      label: 'Claude Code system line',
      tokens: CLI_SYSTEM_LINE_TOKENS + CLI_REQUEST_EXTRA_TOKENS,
      note: 'The CLI’s own system line, plus a fixed overhead every real request carries.',
    },
    ...system,
    environment,
  ]);
  const onDemand = onDemandRules(rules);
  return {
    upFrontTokens: items.at(-1)?.runningTokens ?? 0,
    complete: items.every((item) => item.tokens !== null),
    items,
    onDemand: {
      tokens: onDemand.reduce((sum, rule) => sum + (rule.tokens ?? 0), 0),
      complete: onDemand.every((rule) => rule.tokens !== null),
      rules: onDemand,
    },
  };
};
