import { plural } from '@/lib/words';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { BulkBar } from '@/components/ui/BulkBar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { ListBox, ListItem } from '@/components/ui/ListItem';
import { SearchBox } from '@/components/ui/SearchBox';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';
import { byName } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';
import { claudeModel } from '@shared/validation/Claude';

import type { Agent, Project, Rule, Runbook } from './api/types';
import { useAgents, useProjects, useRules, useRunbooks } from './api/queries';
import { SortBar } from './components/ListParts';
import type {
  AgentChip,
  RuleChip,
  RunbookChip,
  ScopeFilter,
  SortColumn,
} from './logic/libraryLists';
import {
  filterAgents,
  filterRules,
  filterRunbooks,
  inScope,
  liveScope,
  ruleScope,
  sortedBy,
  triggerTips,
} from './logic/libraryLists';

export type Section = 'agents' | 'rules' | 'runbooks';

/** "opus · high · Executes one phase of a plan": settings, then the description when it has one. */
const agentMeta = (agent: Agent): string => {
  const settings = `${agent.defaultModel} · ${agent.defaultEffort}`;
  return agent.description === null ? settings : `${settings} · ${agent.description}`;
};

/** What the agent sends before its first message, mono on the row's right; "+" while counting. */
const agentTotal = (agent: Agent): ReactElement => (
  <Tooltip
    content={
      agent.promptComplete
        ? 'Tokens this agent sends before its first message'
        : 'Tokens this agent sends before its first message. Still counting: at least this many'
    }
  >
    <span>
      {formatTokens(agent.promptTokens)}
      {agent.promptComplete ? '' : '+'}
    </span>
  </Tooltip>
);

/** A rule's or runbook's token figure, with what it counts. */
const itemTokens = (tokens: number | null, what: string): ReactElement => (
  <Tooltip
    content={`${what}: ${tokens === null ? 'not counted yet' : `${formatTokens(tokens)} tokens`}`}
  >
    <span>{formatTokens(tokens)}</span>
  </Tooltip>
);

const agentsLabel = (count: number): string => plural(count, 'agent');

/**
 * A rule's or runbook's name, with the project it belongs to as a tag after it; a global item has
 * no tag. The tag is plain text: the row it sits in is the control.
 */
const ItemTitle = ({
  name,
  projectId,
  projects,
}: {
  readonly name: string;
  readonly projectId: number | null;
  readonly projects: ReadonlyArray<Project> | undefined;
}): ReactElement => {
  if (projectId === null) {
    return <>{name}</>;
  }
  const project = projects?.find((candidate) => candidate.id === projectId)?.name ?? 'a project';
  // the name truncates before the tag does, so a long name never hides which project it is in
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 align-top">
      <span className="truncate">{name}</span>
      <Badge tone="strong" size="sm" className="flex-none">
        <span className="sr-only">in </span>
        {project}
      </Badge>
    </span>
  );
};

const scopeValue = (scope: ScopeFilter): string => String(scope);
const scopeOf = (value: string): ScopeFilter =>
  value === 'all' || value === 'global' ? value : Number(value);

/**
 * Narrows the rules or runbooks to the global ones or one project's. Agents have no scope, and
 * with no project yet every item is global, so neither shows it.
 */
const ScopePicker = ({
  section,
  scope,
  projects = [],
  onScopeChange,
}: {
  readonly section: Section;
  readonly scope: ScopeFilter;
  readonly projects: ReadonlyArray<Project> | undefined;
  readonly onScopeChange: (scope: ScopeFilter) => void;
}): ReactElement | null =>
  section === 'agents' || projects.length === 0 ? null : (
    <Select
      aria-label={`Show ${section} from`}
      value={scopeValue(scope)}
      onValueChange={(value) => onScopeChange(scopeOf(value))}
      className="py-[7px] text-row"
      options={[
        { value: 'all', label: `Global and project ${section}` },
        { value: 'global', label: `Global ${section} only` },
        ...projects.map((project) => ({ value: String(project.id), label: `In ${project.name}` })),
      ]}
    />
  );

const triggerTones = { ALWAYS: 'text-acc', GLOB: 'text-acc-2', RELEVANCE: 'text-warn' } as const;

/** A rule's trigger as the sidebar's three-letter tag. */
const TriggerTag = ({ by }: { readonly by: Rule['trigger']['by'] }): ReactElement => (
  <Tooltip
    content={`${by.charAt(0)}${by.slice(1).toLowerCase()}: ${triggerTips[by].toLowerCase()}`}
  >
    <span
      role="img"
      aria-label={by.toLowerCase()}
      className={cx('w-[30px] font-mono text-[10.5px] leading-none font-medium', triggerTones[by])}
    >
      {by.slice(0, 3)}
    </span>
  </Tooltip>
);

const singular: Record<string, string> = { agents: 'agent', rules: 'rule', runbooks: 'runbook' };

interface ListState<Row> {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: { message: string } | null;
  readonly data: ReadonlyArray<Row> | undefined;
  readonly refetch: () => Promise<unknown>;
}

/** The list's loading, error and empty states, or null when it has rows to show. */
const listStatus = <Row,>(
  query: ListState<Row>,
  noun: string,
  shown: number,
  onNew: () => void,
): ReactElement | null => {
  if (query.isPending) {
    return (
      <div className="grid place-items-center py-10">
        <Spinner label={`Loading ${noun}`} />
      </div>
    );
  }
  if (query.isError) {
    return (
      <EmptyState
        title={`The ${noun} could not be loaded`}
        description={query.error?.message ?? ''}
        action={
          <Button variant="secondary" onClick={() => inBackground(query.refetch())}>
            Try again
          </Button>
        }
      />
    );
  }
  if ((query.data?.length ?? 0) === 0) {
    return (
      <EmptyState
        title={`No ${noun} yet`}
        description={`${noun.charAt(0).toUpperCase()}${noun.slice(1)} you make show up here.`}
        action={<Button onClick={onNew}>New {singular[noun] ?? noun}</Button>}
      />
    );
  }
  return shown === 0 ? (
    <EmptyState title="Nothing matches" description="Clear the search or pick another filter." />
  ) : null;
};

interface LibrarySidebarProps {
  readonly section: Section;
  readonly onSectionChange: (section: Section) => void;
  readonly selectedId: number | null;
  readonly onSelect: (id: number) => void;
  readonly onNew: () => void;
  readonly bulk: boolean;
  readonly onBulkChange: (bulk: boolean) => void;
  readonly picked: ReadonlyArray<number>;
  readonly onPickedChange: (ids: ReadonlyArray<number>) => void;
  readonly stagedCount: number;
}

const agentColumns: ReadonlyArray<SortColumn<Agent>> = [
  { key: 'name', label: 'Name', kind: 'text', value: (agent) => agent.name },
  { key: 'model', label: 'Model', kind: 'text', value: (agent) => agent.defaultModel },
  { key: 'tokens', label: 'Tokens', kind: 'number', value: (agent) => agent.promptTokens },
];
const ruleColumns: ReadonlyArray<SortColumn<Rule>> = [
  { key: 'name', label: 'Name', kind: 'text', value: (rule) => rule.name },
  { key: 'trigger', label: 'Trigger', kind: 'text', value: (rule) => rule.trigger.by },
  {
    key: 'tokens',
    label: 'Tokens',
    kind: 'number',
    value: (rule) => rule.contentTokens ?? Number.NaN,
  },
  { key: 'agents', label: 'Agents', kind: 'number', value: (rule) => rule.agentCount },
];
const runbookColumns: ReadonlyArray<SortColumn<Runbook>> = [
  { key: 'name', label: 'Name', kind: 'text', value: (runbook) => runbook.name },
  {
    key: 'tokens',
    label: 'Tokens',
    kind: 'number',
    value: (runbook) => runbook.contentTokens ?? Number.NaN,
  },
  { key: 'agents', label: 'Agents', kind: 'number', value: (runbook) => runbook.agentCount },
];

const byNameSort: SortState = { key: 'name', direction: 'asc' };

const modelChips: ReadonlyArray<{ value: AgentChip; label: string; tip?: string }> = [
  { value: 'all', label: 'All' },
  { value: 'live', label: 'Live', tip: 'Agents with a session running now' },
  ...Object.values(claudeModel).map((model) => ({
    value: model,
    label: `${model.charAt(0).toUpperCase()}${model.slice(1)}`,
  })),
];

/** A row's props in bulk mode (a box ticking it into the selection) or out of it (opening it). */
const rowSelection = (
  props: LibrarySidebarProps,
  id: number,
):
  | { checked: boolean; selected: boolean; onSelect: () => void }
  | {
      selected: boolean;
      onSelect: () => void;
    } => {
  if (!props.bulk) {
    return { selected: props.selectedId === id, onSelect: () => props.onSelect(id) };
  }
  const picked = props.picked.includes(id);
  return {
    checked: picked,
    selected: picked,
    onSelect: () =>
      props.onPickedChange(
        picked ? props.picked.filter((other) => other !== id) : [...props.picked, id],
      ),
  };
};

const AgentRows = ({
  agents,
  props,
}: {
  readonly agents: ReadonlyArray<Agent>;
  readonly props: LibrarySidebarProps;
}): ReactElement => (
  <>
    {agents.map((agent) => (
      <ListItem
        key={agent.id}
        leading={
          <StatusDot
            status={agent.live ? 'ok' : 'idle'}
            label={agent.live ? 'in a live session' : 'idle'}
          />
        }
        title={agent.name}
        trailing={agentTotal(agent)}
        itemId={agent.id}
        meta={agentMeta(agent)}
        {...rowSelection(props, agent.id)}
      />
    ))}
  </>
);

/** The buttons beside the search box: Select (for bulk edit) and New. */
const SectionActions = ({
  section,
  bulk,
  canSelect,
  onBulkChange,
  onNew,
}: {
  readonly section: Section;
  readonly bulk: boolean;
  readonly canSelect: boolean;
  readonly onBulkChange: (bulk: boolean) => void;
  readonly onNew: () => void;
}): ReactElement => (
  <>
    <Tooltip
      content={
        section === 'agents'
          ? 'Tick several agents and edit them together. Nothing saves until you review it.'
          : `Tick several ${section} and edit their roles together. Nothing saves until you review it.`
      }
    >
      <Button
        variant="secondary"
        className="px-2.5 py-2"
        aria-pressed={bulk}
        disabled={!bulk && !canSelect}
        onClick={() => onBulkChange(!bulk)}
      >
        {bulk ? 'Done' : 'Select'}
      </Button>
    </Tooltip>
    <Button
      variant="secondary"
      className="px-2.5 py-2"
      aria-label={`New ${singular[section] ?? section}`}
      onClick={onNew}
    >
      New
    </Button>
  </>
);

/**
 * The Library's left column: agents, rules and runbooks, each with a search box and filter
 * chips. Each section can switch to multi-select for bulk edit: whole agents, roles only for
 * rules and runbooks.
 */
export const LibrarySidebar = (props: LibrarySidebarProps): ReactElement => {
  const { section, onSectionChange, bulk } = props;
  const agents = useAgents();
  const rules = useRules();
  const runbooks = useRunbooks();
  const projects = useProjects();
  const [search, setSearch] = useState('');
  const [chosenScope, setScope] = useState<ScopeFilter>('all');
  const scope = liveScope(chosenScope, projects.data);
  const [agentChip, setAgentChip] = useState<AgentChip>('all');
  const [ruleChip, setRuleChip] = useState<RuleChip>('all');
  const [runbookChip, setRunbookChip] = useState<RunbookChip>('all');
  // each section keeps its own ordering, by name until another header is clicked
  const [sorts, setSorts] = useState<Readonly<Record<Section, SortState>>>({
    agents: byNameSort,
    rules: byNameSort,
    runbooks: byNameSort,
  });
  const sortOf =
    (name: Section) =>
    (next: SortState): void =>
      setSorts({ ...sorts, [name]: next });
  const agentRows = sortedBy(
    byName(filterAgents(agents.data ?? [], search, agentChip)),
    agentColumns,
    sorts.agents,
  );
  const ruleRows = sortedBy(
    byName(filterRules(rules.data ?? [], search, ruleChip).filter((row) => inScope(row, scope))),
    ruleColumns,
    sorts.rules,
  );
  const runbookRows = sortedBy(
    byName(
      filterRunbooks(runbooks.data ?? [], search, runbookChip).filter((row) => inScope(row, scope)),
    ),
    runbookColumns,
    sorts.runbooks,
  );
  const isBulk = bulk;
  const visibleIds = {
    agents: agentRows.map((row) => row.id),
    rules: ruleRows.map((row) => row.id),
    runbooks: runbookRows.map((row) => row.id),
  }[section];

  const chips = {
    agents: modelChips.map((chip) => (
      <FilterChip
        key={chip.value}
        pressed={agentChip === chip.value}
        onPressedChange={() => setAgentChip(chip.value)}
        className="px-[7px]"
        {...(chip.tip === undefined ? {} : { tip: chip.tip })}
      >
        {chip.label}
      </FilterChip>
    )),
    rules: (
      [
        ['all', 'All', undefined],
        ['ALWAYS', 'Always', triggerTips.ALWAYS],
        ['GLOB', 'Glob', triggerTips.GLOB],
        ['RELEVANCE', 'Relevance', triggerTips.RELEVANCE],
      ] as const
    ).map(([value, label, tip]) => (
      <FilterChip
        key={value}
        pressed={ruleChip === value}
        onPressedChange={() => setRuleChip(value)}
        className="px-[7px]"
        {...(tip === undefined ? {} : { tip })}
      >
        {label}
      </FilterChip>
    )),
    runbooks: (
      [
        ['all', 'All', undefined],
        ['used', 'In use', 'At least one agent gets it, by role or by hand'],
        ['unused', 'Unused', 'No agent gets it, by role or by hand'],
      ] as const
    ).map(([value, label, tip]) => (
      <FilterChip
        key={value}
        pressed={runbookChip === value}
        onPressedChange={() => setRunbookChip(value)}
        className="px-[7px]"
        {...(tip === undefined ? {} : { tip })}
      >
        {label}
      </FilterChip>
    )),
  };

  const rows = {
    agents: listStatus(agents, 'agents', agentRows.length, props.onNew) ?? (
      <AgentRows agents={agentRows} props={props} />
    ),
    rules:
      listStatus(rules, 'rules', ruleRows.length, props.onNew) ??
      ruleRows.map((rule) => (
        <ListItem
          key={rule.id}
          leading={<TriggerTag by={rule.trigger.by} />}
          title={<ItemTitle name={rule.name} projectId={rule.projectId} projects={projects.data} />}
          trailing={itemTokens(rule.contentTokens, 'The rule’s content')}
          itemId={rule.id}
          meta={`${ruleScope(rule)} · ${agentsLabel(rule.agentCount)}`}
          {...rowSelection(props, rule.id)}
        />
      )),
    runbooks:
      listStatus(runbooks, 'runbooks', runbookRows.length, props.onNew) ??
      runbookRows.map((runbook: Runbook) => (
        <ListItem
          key={runbook.id}
          title={
            <ItemTitle name={runbook.name} projectId={runbook.projectId} projects={projects.data} />
          }
          trailing={itemTokens(runbook.contentTokens, 'The runbook’s steps')}
          itemId={runbook.id}
          meta={runbook.description}
          {...rowSelection(props, runbook.id)}
        />
      )),
  };

  return (
    <>
      <div className="grid flex-none grid-cols-[minmax(0,1fr)] gap-2 p-3">
        <SegmentedControl<Section>
          aria-label="Library section"
          value={section}
          onValueChange={onSectionChange}
          segments={[
            { value: 'agents', label: `Agents ${agents.data?.length ?? ''}` },
            { value: 'rules', label: `Rules ${rules.data?.length ?? ''}` },
            { value: 'runbooks', label: `Runbooks ${runbooks.data?.length ?? ''}` },
          ]}
        />
        <div className="flex gap-2">
          <SearchBox
            value={search}
            onValueChange={setSearch}
            placeholder="Search"
            aria-label={`Search ${section}`}
            className="flex-1"
          />
          <SectionActions
            section={section}
            bulk={bulk}
            canSelect={visibleIds.length > 0}
            onBulkChange={props.onBulkChange}
            onNew={props.onNew}
          />
        </div>
        <div role="group" aria-label={`Filter ${section}`} className="flex flex-wrap gap-0.5">
          {chips[section]}
        </div>
        <ScopePicker
          section={section}
          scope={scope}
          projects={projects.data}
          onScopeChange={setScope}
        />
        {section === 'agents' ? (
          <SortBar
            noun="agents"
            columns={agentColumns}
            sort={sorts.agents}
            onSortChange={sortOf('agents')}
          />
        ) : null}
        {section === 'rules' ? (
          <SortBar
            noun="rules"
            columns={ruleColumns}
            sort={sorts.rules}
            onSortChange={sortOf('rules')}
          />
        ) : null}
        {section === 'runbooks' ? (
          <SortBar
            noun="runbooks"
            columns={runbookColumns}
            sort={sorts.runbooks}
            onSortChange={sortOf('runbooks')}
          />
        ) : null}
      </div>
      {isBulk ? (
        <BulkBar
          selected={props.picked.length}
          total={visibleIds.length}
          staged={props.stagedCount}
          onSelectAll={() => props.onPickedChange(visibleIds)}
          onClear={() => props.onPickedChange([])}
        />
      ) : null}
      <ListBox
        aria-label={section.charAt(0).toUpperCase() + section.slice(1)}
        multiselectable={isBulk}
      >
        {rows[section]}
      </ListBox>
    </>
  );
};
