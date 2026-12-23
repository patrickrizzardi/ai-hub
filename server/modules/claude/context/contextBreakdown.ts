import { join } from 'node:path';
import Project from '../../../database/models/Project';
import type { AgentView } from '../../../../shared/validation/Agent';
import { isHubTool, withAlwaysOnClaudeTools } from '../../../../shared/validation/Claude';
import type { HubToolName } from '../../../../shared/validation/Claude';
import type {
  ContextBreakdown,
  ContextItem,
  LineContextBlock,
  OnDemandRule,
  PerUseItem,
} from '../../../../shared/validation/ContextBreakdown';
import type { PromptText } from '../../../../shared/validation/PromptText';
import {
  CONTEXT_NUDGE_MESSAGE,
  QUESTION_FIXED_TEXT,
  RUN_NUDGE_MESSAGE,
  WAKE_UP_FIXED_TEXT,
} from '../../sessions/hubMessage';
import { INTERRUPT_NOTE_BLOCK } from '../../sessions/interruptNote';
import { attachedItems, loadLibrary } from '../../library/agentLibrary';
import { findRulesByIds } from '../../library/rules';
import { findRunbooksByIds } from '../../library/runbooks';
import { grantedHubToolsFor } from '../../org/reach';
import { projectsRoot } from '../../projects/workspace';
import { hubSettings } from '../../settings/hubSettings';
import { hubToolLimits } from '../tools/settings';
import type { HubSettingValues } from '../../../../shared/validation/HubSettings';
import { AGENT_TAG, composeSystemPrompt, toolPromptBlocks } from '../platformPrompt';
import type { PromptPart } from '../platformPrompt';
import { composeContext } from './composeContext';
import type { ContextInput } from './composeContext';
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
  wrapperProbe,
} from './contextConstants';
import type { MeasuredTexts, MeasureMode } from './contextConstants';
import { isGlobRule } from './globRules';
import { remoteMcpOf } from './remoteMcpCost';
import type { RemoteMcpCost } from './remoteMcpCost';
import { hubToolsText } from './hubToolsText';
import { buildLineContext, buildLineContexts } from './lineContext';
import { effectiveProjectIds } from '../../projects/agentAccess';
import { succeed } from '../../notes/errors';
import type { NoteResult } from '../../notes/errors';
import { loadAudienceNotesFor, loadContextRows } from './loadContext';
import type { ContextPiece } from './piece';
import { isRelevanceRule, RULES_BLOCK_JOINS, RULES_BLOCK_TEXTS } from './relevanceRules';

/*
 * What an agent sends the model before its conversation starts, counted without measuring anything
 * per request. It is built from the same two functions a turn is built from: composeContext
 * (the injected pieces) and composeSystemPrompt (the hub's blocks, the agent's definition, then
 * those pieces, in that order), so the items are the parts a turn sends and cannot drift from
 * them. The breakdown carries the counts and no text: stored counts from the rows (a runbook's
 * headerTokens, a rule's contentTokens, an agent's definitionTokens and toolsTokens) plus the
 * constants of contextConstants.ts. Each part of the system prompt is wrapped in a tag that names
 * it (wrapPart, platformPrompt.ts), and a stored count is of the text inside the tag, so a part's
 * count adds the wrapper (the tags and their two line breaks), measured like the hub's other texts;
 * a hub block, measured whole, and a line context block, whose body is measured as sent, carry
 * theirs in the measurement. The same assembly also yields each item's text, for the
 * agent's prompt read (buildPromptText, shared/validation/PromptText.ts): the text of the parts a
 * turn sends, the hub tools' definitions, the built-in tool names, and none for what the CLI owns
 * (its system line, the environment block).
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

// An item with the text the hub holds for it (null when the CLI owns it), and the note that says
// what the text leaves out when that differs from the item's own note.
interface Texted {
  draft: Draft;
  text: string | null;
  textNote?: string;
}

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
  notes: 'notes',
} as const;

// The item for a part of the system prompt, with the part's text as sent.
const systemItem = (part: PromptPart, { piece, agent, measured, lead }: SystemContext): Texted => {
  if (part.source === 'hub') {
    return {
      draft: {
        kind: 'hub',
        label: `Hub: ${part.id}`,
        tokens: total([measured.of(part.text), lead]),
      },
      text: part.text,
    };
  }
  if (part.source === 'agent') {
    return {
      draft: {
        kind: 'agent',
        label: 'Agent definition',
        // the stored count is of the definition alone; the tag around it is counted beside it
        tokens: total([agent.definitionTokens, measured.wrapper(AGENT_TAG), lead]),
      },
      text: part.text,
    };
  }
  if (piece === undefined) throw new Error(`No piece composed the ${part.source} part`);
  return {
    draft: {
      kind: systemItemKind[part.source],
      label: piece.label,
      tokens: total([
        piece.tokens,
        piece.fixedText === '' ? 0 : measured.of(piece.fixedText),
        measured.breakTokens === null ? null : piece.joins * measured.breakTokens,
        // every stored count is of the inner text; the tag around it is counted beside them
        measured.wrapper(piece.tag),
        lead,
      ]),
      entries: piece.entries,
    },
    text: part.text,
  };
};

const withRunningTotals = (drafts: Array<Draft>): Array<ContextItem> => {
  let running = 0;
  return drafts.map((draft) => {
    running += draft.deferred === true ? 0 : (draft.tokens ?? 0);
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
// one while it has none. `paths` are the workspace paths of the agent's projects, null for a project
// with none.
const workspacesOf = (paths: Array<string | null>): Array<string> => {
  const present = paths.flatMap((path) => (path === null ? [] : [path]));
  return present.length === 0 ? [join(projectsRoot(), SAMPLE_WORKSPACE_ID)] : present;
};

// The workspace paths of one agent's projects, read for it.
const projectPaths = async (agent: AgentView): Promise<Array<string | null>> => {
  const projectIds = effectiveProjectIds(agent);
  return projectIds.length === 0
    ? []
    : (
        await Project.findAll({
          attributes: ['workspacePath'],
          where: { id: projectIds, userId: agent.userId },
        })
      ).map(({ workspacePath }) => workspacePath);
};

// The folder's path is in the environment block, so the longest-costing folder is the worst case.
const cwdTokens = (workspaces: Array<string>, measured: MeasuredTexts): number | null => {
  const counts = workspaces.map((path) => measured.of(path));
  return counts.includes(null) ? null : Math.max(...counts.map((n) => n ?? 0));
};

const folderNote = (agent: AgentView, scratch: boolean): string => {
  if (scratch) return "the session's scratch folder, as it runs with no project";
  return effectiveProjectIds(agent).length === 0
    ? 'a project folder like a hub workspace, as the agent has no project yet'
    : "the costliest of the agent's project folders";
};

const environmentNote = (agent: AgentView, scratch: boolean): string =>
  `Counted for the agent's default model (${agent.defaultModel}) and ${folderNote(agent, scratch)}; the CLI's real block differs by a few tokens with the date and the host.`;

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
  ...(settings.contextNudgeLevels.length === 0
    ? []
    : [
        {
          kind: 'contextNudge' as const,
          label: 'Hub: context size nudge',
          tokens: total([measured.of(CONTEXT_NUDGE_MESSAGE), MID_RUN_MESSAGE_TOKENS]),
          note: `Sent once per size: when the context first reaches ${nudgeSizesText(settings.contextNudgeLevels, settings.contextNudgeEveryTokens)}. The first send is this message; each later one is shorter.`,
        },
      ]),
];

const nudgeSizesText = (levels: ReadonlyArray<number>, everyTokens: number): string => {
  const sizes = levels.map((level) => level.toLocaleString('en-US')).join(', ');
  return everyTokens === 0
    ? `${sizes} tokens`
    : `${sizes} tokens, then every ${everyTokens.toLocaleString('en-US')} after that`;
};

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
            note: "Sent when an agent it dispatched finishes while it is not waiting for it; the agent's closing reply and the hub's figures come on top, and, when that agent's context is large, the hub's note on it.",
          },
        ]
      : []),
    ...(granted.includes('mcp__hub__dispatch_agent')
      ? [
          {
            kind: 'question' as const,
            label: 'Hub: question of a dispatched agent',
            tokens: total([measured.of(QUESTION_FIXED_TEXT), blockJoin]),
            note: "Sent when an agent it dispatched asks it a question while it is not waiting for agents; the question's session, agent name and text come on top.",
          },
        ]
      : []),
    ...nudgeItems(settings, measured),
  ];
};

// What an agent's breakdown is made from, read: its effective runbooks and rules, its folders, and
// the line context blocks (the ones a session was last given, or those a session started now would
// get from the agent's lines in the chart). scratch: the one folder is a no-project session's
// scratch folder.
interface Sources {
  runbooks: ContextInput['runbooks'];
  rules: ContextInput['rules'];
  notes: ContextInput['notes'];
  lineContext: Array<LineContextBlock>;
  workspaces: Array<string>;
  scratch: boolean;
}

// The pieces and parts an agent's prompt is composed of, and every text the breakdown must have
// measured to count them (what measureFixed is asked for).
const compose = (
  agent: AgentView,
  { runbooks, rules, lineContext, notes, workspaces }: Sources,
  granted: ReadonlyArray<HubToolName>,
): {
  pieces: Array<ContextPiece>;
  parts: Array<PromptPart>;
  texts: Array<string>;
} => {
  const pieces = composeContext({ runbooks, rules, lineContext, notes });
  const { parts } = composeSystemPrompt(
    agent.definition,
    pieces.map((piece) => piece.part),
    // the blocks about the agent's tools (the text its hub tools share and the tool map), as a
    // launch sends them; the map lines built-in tools too
    toolPromptBlocks(
      withAlwaysOnClaudeTools(
        [...agent.tools.filter((name) => !isHubTool(name)), ...granted],
        agent.mcpServerIds.length > 0,
      ),
    ),
  );
  return {
    pieces,
    parts,
    texts: [
      ...workspaces,
      ...RULES_BLOCK_TEXTS,
      INTERRUPT_NOTE_BLOCK,
      WAKE_UP_FIXED_TEXT,
      QUESTION_FIXED_TEXT,
      RUN_NUDGE_MESSAGE,
      CONTEXT_NUDGE_MESSAGE,
      // a hub block is measured whole, wrapper included; every other part is its stored counts, its
      // fixed text and the wrapper of its tag
      ...parts.flatMap((part) => {
        if (part.source === 'hub') return [part.text];
        if (part.source === 'agent') return [wrapperProbe(AGENT_TAG)];
        const piece = pieces.find((candidate) => candidate.part === part);
        if (piece === undefined) return [];
        return piece.fixedText === ''
          ? [wrapperProbe(piece.tag)]
          : [piece.fixedText, wrapperProbe(piece.tag)];
      }),
    ],
  };
};

// The breakdown and, for each of its items in the same order, the text the hub holds for it, from
// what compose made and the measurements it asked for. Nothing is read or measured here, so a list
// of agents is totalled by the same code the one agent's GET runs.
interface Assembly {
  sources: Sources;
  composed: ReturnType<typeof compose>;
  measured: MeasuredTexts;
  // the hub tools the agent's seat is granted (org/reach.ts grantedHubTools), or those a session
  // was last served
  granted: Array<HubToolName>;
  // what the granted hub tools cost; null when that could not be measured
  hubToolTokens: number | null;
  remoteMcp: Array<RemoteMcpCost>;
  settings: HubSettingValues;
}

interface Assembled {
  breakdown: ContextBreakdown;
  texts: Array<Pick<Texted, 'text' | 'textNote'>>;
}

const TOOLS_TEXT_NOTE =
  "The agent's built-in tool names. Their schemas belong to the Claude Code CLI, so their text is not shown here: the count is a stored measurement of them (toolsTokens), with the placeholder tool the CLI adds whenever an agent has tools.";

const assemble = (
  agent: AgentView,
  {
    sources: { rules, lineContext, workspaces, scratch },
    composed: { pieces, parts },
    measured,
    granted,
    hubToolTokens,
    remoteMcp,
    settings,
  }: Assembly,
): Assembled => {
  const builtIn = agent.tools.filter((name) => !isHubTool(name));
  const tools: Array<Texted> = [
    ...(builtIn.length + granted.length === 0
      ? []
      : [
          {
            draft: {
              kind: 'tools' as const,
              label: 'Tools',
              tokens: total([agent.toolsTokens, TOOL_PLACEHOLDER_TOKENS]),
              note: 'The tool schemas, with the placeholder tool the CLI adds whenever an agent has tools.',
            },
            text: builtIn.length === 0 ? null : builtIn.join('\n'),
            textNote: TOOLS_TEXT_NOTE,
          },
        ]),
    ...(granted.length === 0
      ? []
      : [
          {
            draft: {
              kind: 'hubTools' as const,
              label: 'Hub tools',
              tokens: total([hubToolTokens, HUB_TOOLS_REQUEST_TOKENS]),
              deferred: true,
              note: "The hub's own tools the agent is granted, by its org chart lines (dispatching, consulting or asking other agents) or by attaching them (reading the org chart), their descriptions and input schemas. They are deferred: a run carries none of them until the agent loads a tool with ToolSearch, so this count is not in the up-front total; the tool map holds each tool's line.",
            },
            text: hubToolsText(granted, hubToolLimits(settings)),
          },
        ]),
    ...(remoteMcp.length === 0
      ? []
      : [
          {
            draft: {
              kind: 'mcpTools' as const,
              label: 'Remote MCP tools',
              tokens: total(remoteMcp.map(({ schemaTokens }) => schemaTokens)),
              deferred: true,
              note: "The tool schemas of the agent's remote MCP servers, from each server's last Test; a server not tested since this count was added shows as not measured. They are deferred: a run carries none of them until the agent loads a tool with ToolSearch, so this count is not in the up-front total.",
            },
            text: remoteMcp
              .map(({ name, toolNames }) => `${name}: ${toolNames.join(', ')}`)
              .join('\n'),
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
  // the CLI owns the environment block and its own system line: the hub counts them and holds no text
  const environment: Texted = {
    draft: {
      kind: 'environment',
      label: 'Environment',
      tokens: total([
        ENVIRONMENT_BLOCK_TOKENS[agent.defaultModel],
        cwdTokens(workspaces, measured),
      ]),
      note: environmentNote(agent, scratch),
    },
    text: null,
  };

  const texted: Array<Texted> = [
    ...tools,
    {
      draft: {
        kind: 'cli',
        label: 'Claude Code system line',
        tokens: CLI_SYSTEM_LINE_TOKENS + CLI_REQUEST_EXTRA_TOKENS,
        note: 'The CLI’s own system line, plus a fixed overhead every real request carries.',
      },
      text: null,
    },
    ...system,
    environment,
  ];
  const items = withRunningTotals(texted.map(({ draft }) => draft));
  const onDemand = onDemandRules(rules, measured);
  return {
    breakdown: {
      upFrontTokens: items.at(-1)?.runningTokens ?? 0,
      complete: items.every((item) => item.deferred === true || item.tokens !== null),
      items,
      onDemand: {
        tokens: onDemand.reduce((sum, rule) => sum + (rule.tokens ?? 0), 0),
        complete: onDemand.every((rule) => rule.tokens !== null),
        rules: onDemand,
      },
      perUse: perUseItems(granted, measured, settings),
      lineContext,
    },
    texts: texted.map(({ text, textNote }) =>
      textNote === undefined ? { text } : { text, textNote },
    ),
  };
};

// Reads what the breakdown is made from and assembles it. `granted` is the hub tools the agent's
// seat is granted (org/reach.ts grantedHubTools), or those a session was last served. `lineContext`
// is the blocks a session was last given; without it, the blocks a session started now would get from
// the agent's lines in the chart. `scratchFolder` is the folder of a session started with no
// project, counted in place of the agent's project folders. `projectId` is a session's project,
// whose own rules and runbooks it gets (loadContext.ts); an agent's own breakdown, which belongs to
// no session, passes null and counts the items it has attached alone.
export interface BreakdownScope {
  projectId: number | null;
  lineContext?: Array<LineContextBlock>;
  scratchFolder?: string;
}

const buildAssembled = async (
  agent: AgentView,
  granted: Array<HubToolName>,
  { projectId, lineContext, scratchFolder }: BreakdownScope,
): Promise<NoteResult<Assembled>> => {
  const rows = await loadContextRows(agent, projectId);
  if (!rows.ok) return rows;
  const { runbooks, rules, notes } = rows.value;
  const sources = {
    runbooks,
    rules,
    notes,
    lineContext: lineContext ?? (await buildLineContext(agent)),
    workspaces:
      scratchFolder === undefined ? workspacesOf(await projectPaths(agent)) : [scratchFolder],
    scratch: scratchFolder !== undefined,
  };
  const composed = compose(agent, sources, granted);
  const settings = await hubSettings();
  const [measured, hubToolTokens, remoteMcpOfAgent] = await Promise.all([
    measureFixed(composed.texts, agent.userId),
    measureHubTools(granted, hubToolLimits(settings), agent.userId),
    remoteMcpOf(agent.userId, [agent]),
  ]);
  return succeed(
    assemble(agent, {
      sources,
      composed,
      measured,
      granted,
      hubToolTokens,
      remoteMcp: remoteMcpOfAgent.get(agent.id) ?? [],
      settings,
    }),
  );
};

// The agent's or a session's breakdown, or the refusal of a failed read of its rules, runbooks or
// notes (loadContext.ts): never a breakdown missing the notes it could not read.
export const buildContextBreakdown = async (
  agent: AgentView,
  granted: Array<HubToolName>,
  scope: BreakdownScope,
): Promise<NoteResult<ContextBreakdown>> => {
  const assembled = await buildAssembled(agent, granted, scope);
  return assembled.ok ? succeed(assembled.value.breakdown) : assembled;
};

/*
 * The agent's breakdown items with the text behind each (shared/validation/PromptText.ts), for the
 * hub tools its seat is granted now. It is the same assembly as buildContextBreakdown, so the
 * items, their order, labels and counts are the agent GET's own and the text is what that item is
 * made of. The tools item's note is replaced by one saying why only the names are shown.
 */
export const buildPromptText = async (
  agent: AgentView,
  granted: Array<HubToolName>,
): Promise<NoteResult<PromptText>> => {
  // the agent's own prompt, in no session: no project's items
  const assembled = await buildAssembled(agent, granted, { projectId: null });
  if (!assembled.ok) return assembled;
  const { breakdown, texts } = assembled.value;
  return succeed({
    items: breakdown.items.map(({ kind, label, tokens, note }, i) => {
      const { text, textNote } = texts[i] ?? { text: null };
      const shownNote = textNote ?? note;
      return { kind, label, tokens, text, ...(shownNote === undefined ? {} : { note: shownNote }) };
    }),
  });
};

/*
 * What every one of these agents sends before its first message (the breakdown's `upFrontTokens`
 * and `complete`), for the agent list. The same `assemble` as the agent's GET, fed from reads
 * made once for all of them: the library (who gets which rule and runbook is resolved in memory by
 * agentLibrary.ts), the rows those agents get, their projects' folders and the settings. What each
 * agent's lines in the chart give it (its granted hub tools and line context blocks, as a session
 * started now would get them) and its always-on notes are read once for all of them, in a fixed
 * number of queries, and are what the agent's own GET reads for it. The texts
 * to measure are gathered across the agents and measured in one call, so a cold start boots the
 * meter once, not once per agent. `complete` is false while anything is unmeasured, and the total
 * is then a lower bound. With mode 'background' the texts and tool sets not measured yet are started
 * and left unmeasured in the answer, which returns without waiting for them.
 */
export const promptTotals = async (
  userId: number,
  agents: Array<AgentView>,
  mode: MeasureMode = 'wait',
): Promise<NoteResult<Map<number, { tokens: number; complete: boolean }>>> => {
  if (agents.length === 0) return succeed(new Map());
  const library = await loadLibrary(userId);
  const attached = agents.map((agent) => ({
    agent,
    ruleIds: new Set(attachedItems(library, agent, 'rule').map((item) => item.id)),
    runbookIds: new Set(attachedItems(library, agent, 'runbook').map((item) => item.id)),
  }));
  const rules = await findRulesByIds(userId, [...new Set(attached.flatMap((a) => [...a.ruleIds]))]);
  const runbooks = await findRunbooksByIds(userId, [
    ...new Set(attached.flatMap((a) => [...a.runbookIds])),
  ]);
  const projectIds = [...new Set(agents.flatMap((agent) => effectiveProjectIds(agent)))];
  const projects =
    projectIds.length === 0
      ? []
      : await Project.findAll({
          attributes: ['id', 'workspacePath'],
          where: { id: projectIds, userId },
        });
  const pathOf = new Map(projects.map(({ id, workspacePath }) => [id, workspacePath]));
  const settings = await hubSettings();

  const agentIds = agents.map((agent) => agent.id);
  const [grantedOf, lineContextOf, notesOf] = await Promise.all([
    grantedHubToolsFor(userId, agentIds, null),
    buildLineContexts(userId, agents),
    loadAudienceNotesFor(userId, agentIds, null),
  ]);
  if (!notesOf.ok) return notesOf;
  const seats = agents.map((agent) => {
    const granted = grantedOf.get(agent.id);
    const lineContext = lineContextOf.get(agent.id);
    const notes = notesOf.value.get(agent.id);
    if (granted === undefined || lineContext === undefined || notes === undefined) {
      throw new Error(`No seat read for agent ${agent.id}`);
    }
    return { granted, lineContext, notes };
  });

  const prepared = attached.map(({ agent, ruleIds, runbookIds }, i) => {
    const seat = seats[i];
    if (seat === undefined) throw new Error(`No seat read for agent ${agent.id}`);
    const sources: Sources = {
      runbooks: runbooks.filter((row) => runbookIds.has(row.id)),
      rules: rules.filter((row) => ruleIds.has(row.id)),
      notes: seat.notes,
      lineContext: seat.lineContext,
      workspaces: workspacesOf(
        effectiveProjectIds(agent).flatMap((id) =>
          pathOf.has(id) ? [pathOf.get(id) ?? null] : [],
        ),
      ),
      scratch: false,
    };
    return {
      agent,
      granted: seat.granted,
      sources,
      composed: compose(agent, sources, seat.granted),
    };
  });
  const [measured, hubTools, remoteMcpOfAgent] = await Promise.all([
    measureFixed(
      prepared.flatMap(({ composed }) => composed.texts),
      userId,
      mode,
    ),
    Promise.all(
      prepared.map(async ({ granted }) =>
        measureHubTools(granted, hubToolLimits(settings), userId, mode),
      ),
    ),
    remoteMcpOf(userId, agents),
  ]);
  return succeed(
    new Map(
      prepared.map(({ agent, granted, sources, composed }, i) => {
        const { breakdown } = assemble(agent, {
          sources,
          composed,
          measured,
          granted,
          hubToolTokens: hubTools[i] ?? null,
          remoteMcp: remoteMcpOfAgent.get(agent.id) ?? [],
          settings,
        });
        return [agent.id, { tokens: breakdown.upFrontTokens, complete: breakdown.complete }];
      }),
    ),
  );
};
