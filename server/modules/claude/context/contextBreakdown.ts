import { join } from 'node:path';
import Project from '../../../database/models/Project';
import type { AgentView } from '../../../../shared/validation/Agent';
import { isHubTool } from '../../../../shared/validation/Claude';
import type { HubToolName } from '../../../../shared/validation/Claude';
import type {
  ContextBreakdown,
  ContextItem,
  LineContextBlock,
  OnDemandRule,
  PerUseItem,
} from '../../../../shared/validation/ContextBreakdown';
import {
  CONTEXT_NUDGE_MESSAGE,
  RUN_NUDGE_MESSAGE,
  WAKE_UP_FIXED_TEXT,
} from '../../sessions/hubMessage';
import { INTERRUPT_NOTE_BLOCK } from '../../sessions/interruptNote';
import { projectsRoot } from '../../projects/workspace';
import { hubSettings } from '../../settings/hubSettings';
import { hubToolLimits } from '../tools/settings';
import type { HubSettingValues } from '../../../../shared/validation/HubSettings';
import { composeSystemPrompt } from '../platformPrompt';
import type { PromptPart } from '../platformPrompt';
import { composeContext } from './composeContext';
import {
  CLI_REQUEST_EXTRA_TOKENS,
  CLI_SYSTEM_LINE_TOKENS,
  ENVIRONMENT_BLOCK_TOKENS,
  HOOK_INJECTION_TOKENS,
  HUB_TOOLS_REQUEST_TOKENS,
  measureFixed,
  MID_RUN_MESSAGE_TOKENS,
  measureHubTools,
  SAMPLE_WORKSPACE_ID,
  TOOL_PLACEHOLDER_TOKENS,
} from './contextConstants';
import type { MeasuredTexts } from './contextConstants';
import { isGlobRule } from './globRules';
import { buildLineContext } from './lineContext';
import { loadContextRows } from './loadContext';
import type { ContextPiece } from './piece';
import { isRelevanceRule, RULES_BLOCK_JOINS, RULES_BLOCK_TEXTS } from './relevanceRules';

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
 * The hub's own tools (claude/tools/), for an agent whose seat is granted any, are an item of their
 * own after the agent's tool schemas, measured as a run serves them. The texts the hub adds each time
 * something happens (an interrupt's note, the report of a dispatched session, the two nudges while
 * they are switched on) are listed per use.
 *
 * A count that is null (not measured yet) leaves the item's tokens null and `complete` false; it
 * is never counted as 0.
 *
 * Rules that are not in the system prompt (GLOB and RELEVANCE) are listed on demand, each with
 * what one injection of it adds: a GLOB rule with the framing the CLI puts around a hook's text, a
 * RELEVANCE rule with the block the hub appends it to the user's message in, measured the way the
 * hub's other texts are. The block's cost is counted for each rule as if it came alone, so several
 * rules arriving with one message cost a little less than the sum.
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

const systemItemKind = {
  runbookIndex: 'runbooks',
  alwaysRules: 'rules',
  lineContext: 'lineContext',
} as const;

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
    kind: systemItemKind[part.source],
    label: piece.label,
    tokens: total([
      piece.tokens,
      // a line context block's count is its whole text: it has no introduction to measure
      piece.fixedText === '' ? 0 : measured.of(piece.fixedText),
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

// What the block a RELEVANCE rule is appended in adds around one rule (relevanceRules.ts): its
// opening and closing, and the joins between them, the user's text and the rule.
const relevanceFraming = (measured: MeasuredTexts): number | null =>
  total([
    ...RULES_BLOCK_TEXTS.map((text) => measured.of(text)),
    measured.breakTokens === null ? null : RULES_BLOCK_JOINS * measured.breakTokens,
  ]);

// The GLOB rules, then the RELEVANCE rules (the order listed in composeContext.ts), each by name.
const onDemandRules = (
  rules: Array<OnDemandSource>,
  measured: MeasuredTexts,
): Array<OnDemandRule> => {
  // plain string order, not localeCompare: it must match the order the rules are sent in
  const byName = [...rules].sort((a, b) => (a.name < b.name ? -1 : 1));
  const framing = relevanceFraming(measured);
  return [
    ...byName.filter(isGlobRule).map((rule) => ({
      id: rule.id,
      name: rule.name,
      trigger: 'GLOB' as const,
      globs: rule.trigger.globs,
      tokens: total([rule.contentTokens, HOOK_INJECTION_TOKENS]),
    })),
    ...byName.filter(isRelevanceRule).map((rule) => ({
      id: rule.id,
      name: rule.name,
      trigger: 'RELEVANCE' as const,
      tokens: total([rule.contentTokens, framing]),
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

const minutes = (seconds: number): string =>
  seconds % 60 === 0 ? `${seconds / 60} minutes` : `${seconds} seconds`;

// The nudges in force (runWatch.ts): a message of its own, sent into a running run.
const nudgeItems = (settings: HubSettingValues, measured: MeasuredTexts): Array<PerUseItem> => [
  ...(settings.runNudgeSeconds === 0
    ? []
    : [
        {
          kind: 'runNudge' as const,
          label: 'Hub: run time nudge',
          tokens: total([measured.of(RUN_NUDGE_MESSAGE), MID_RUN_MESSAGE_TOKENS]),
          note: `Sent at most once per run, when the run has been working for ${minutes(settings.runNudgeSeconds)} (time spent waiting on its agents not counted).`,
        },
      ]),
  ...(settings.contextNudgeTokens === 0
    ? []
    : [
        {
          kind: 'contextNudge' as const,
          label: 'Hub: context size nudge',
          tokens: total([measured.of(CONTEXT_NUDGE_MESSAGE), MID_RUN_MESSAGE_TOKENS]),
          note: `Sent at most once per run, once the context reaches ${settings.contextNudgeTokens.toLocaleString('en-US')} tokens.`,
        },
      ]),
];

// What one interrupt and one wake-up add. Each is a text block of its own in a user message, so
// one join is counted with it, the same price as a join in the system prompt.
const perUseItems = (
  granted: Array<HubToolName>,
  measured: MeasuredTexts,
  settings: HubSettingValues,
): Array<PerUseItem> => {
  const blockJoin = measured.breakTokens;
  return [
    {
      kind: 'interruptNote',
      label: 'Hub: interrupt note',
      tokens: total([measured.of(INTERRUPT_NOTE_BLOCK), blockJoin]),
      note: 'Sent in front of a message that interrupted the agent, once per interrupt.',
    },
    ...(granted.includes('mcp__hub__dispatch_agent')
      ? [
          {
            kind: 'wakeUp' as const,
            label: 'Hub: report of a dispatched agent',
            tokens: total([measured.of(WAKE_UP_FIXED_TEXT), blockJoin]),
            note: "Sent when an agent it dispatched finishes while it is not waiting for it; the agent's closing reply and the hub's figures come on top.",
          },
        ]
      : []),
    ...nudgeItems(settings, measured),
  ];
};

// `granted` is the hub tools the agent's seat is granted (org/reach.ts grantedHubTools), or those
// a session started with. `lineContext` is the blocks a session started with; without it, the
// blocks a session started now would get from the agent's lines in the chart.
export const buildContextBreakdown = async (
  agent: AgentView,
  granted: Array<HubToolName>,
  lineContext?: Array<LineContextBlock>,
): Promise<ContextBreakdown> => {
  const { runbooks, rules } = await loadContextRows(agent);
  const blocks = lineContext ?? (await buildLineContext(agent));
  const pieces = composeContext({ runbooks, rules, lineContext: blocks });
  const { parts } = composeSystemPrompt(
    agent.definition,
    pieces.map((piece) => piece.part),
  );

  const workspaces = await workspacePaths(agent);
  const builtIn = agent.tools.filter((name) => !isHubTool(name));
  const settings = await hubSettings();
  const [measured, hubToolTokens] = await Promise.all([
    measureFixed([
      ...workspaces,
      ...RULES_BLOCK_TEXTS,
      INTERRUPT_NOTE_BLOCK,
      WAKE_UP_FIXED_TEXT,
      RUN_NUDGE_MESSAGE,
      CONTEXT_NUDGE_MESSAGE,
      ...parts.flatMap((part) => {
        if (part.source === 'hub') return [part.text];
        const piece = pieces.find((candidate) => candidate.part === part);
        return piece === undefined || piece.fixedText === '' ? [] : [piece.fixedText];
      }),
    ]),
    measureHubTools(granted, hubToolLimits(settings)),
  ]);

  const tools: Array<Draft> = [
    ...(builtIn.length + granted.length === 0
      ? []
      : [
          {
            kind: 'tools' as const,
            label: 'Tools',
            tokens: total([agent.toolsTokens, TOOL_PLACEHOLDER_TOKENS]),
            note: 'The tool schemas, with the placeholder tool the CLI adds whenever an agent has tools.',
          },
        ]),
    ...(granted.length === 0
      ? []
      : [
          {
            kind: 'hubTools' as const,
            label: 'Hub tools',
            tokens: total([hubToolTokens, HUB_TOOLS_REQUEST_TOKENS]),
            note: "The hub's own tools the agent's org chart lines grant it (dispatching, consulting or asking other agents), their descriptions and input schemas.",
          },
        ]),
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
  const onDemand = onDemandRules(rules, measured);
  return {
    upFrontTokens: items.at(-1)?.runningTokens ?? 0,
    complete: items.every((item) => item.tokens !== null),
    items,
    onDemand: {
      tokens: onDemand.reduce((sum, rule) => sum + (rule.tokens ?? 0), 0),
      complete: onDemand.every((rule) => rule.tokens !== null),
      rules: onDemand,
    },
    perUse: perUseItems(granted, measured, settings),
    lineContext: blocks,
  };
};
