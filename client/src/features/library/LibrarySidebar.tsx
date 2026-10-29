import type { ReactElement } from 'react';
import { useState } from 'react';

import { BulkBar } from '@/components/ui/BulkBar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { ListBox, ListItem } from '@/components/ui/ListItem';
import { SearchBox } from '@/components/ui/SearchBox';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import { formatTokens } from '@/lib/tokens';
import { claudeModel } from '@shared/validation/Claude';

import type { Agent, Rule, Runbook } from './api/types';
import { useAgents, useRules, useRunbooks } from './api/queries';
import type { AgentChip, RuleChip, RunbookChip } from './logic/libraryLists';
import { byName, filterAgents, filterRules, filterRunbooks, ruleScope } from './logic/libraryLists';

export type Section = 'agents' | 'rules' | 'runbooks';

/** "opus · high · Executes one phase of a plan": settings, then the description when it has one. */
const agentMeta = (agent: Agent): string => {
  const settings = `${agent.defaultModel} · ${agent.defaultEffort}`;
  return agent.description === null ? settings : `${settings} · ${agent.description}`;
};

/** What the agent sends before its first message, mono on the row's right; "+" while counting. */
const agentTotal = (agent: Agent): ReactElement =>
  agent.promptComplete ? (
    <>{formatTokens(agent.promptTokens)}</>
  ) : (
    <span title="Still counting: at least this many tokens">
      {formatTokens(agent.promptTokens)}+
    </span>
  );

const agentsLabel = (count: number): string => `${count} agent${count === 1 ? '' : 's'}`;

const triggerTones = { ALWAYS: 'text-acc', GLOB: 'text-acc-2', RELEVANCE: 'text-warn' } as const;

/** A rule's trigger as the sidebar's three-letter tag. */
const TriggerTag = ({ by }: { readonly by: Rule['trigger']['by'] }): ReactElement => (
  <span
    role="img"
    aria-label={by.toLowerCase()}
    className={cx('w-[30px] font-mono text-[10.5px] leading-none font-medium', triggerTones[by])}
  >
    {by.slice(0, 3)}
  </span>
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

const modelChips: ReadonlyArray<{ value: AgentChip; label: string; tip?: string }> = [
  { value: 'all', label: 'All' },
  { value: 'live', label: 'Live', tip: 'Agents with a session running now' },
  ...Object.values(claudeModel).map((model) => ({
    value: model,
    label: `${model.charAt(0).toUpperCase()}${model.slice(1)}`,
  })),
];

const AgentRows = ({
  agents,
  props,
}: {
  readonly agents: ReadonlyArray<Agent>;
  readonly props: LibrarySidebarProps;
}): ReactElement => (
  <>
    {agents.map((agent) => {
      const picked = props.picked.includes(agent.id);
      return (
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
          meta={agentMeta(agent)}
          {...(props.bulk
            ? {
                checked: picked,
                selected: picked,
                onSelect: () =>
                  props.onPickedChange(
                    picked
                      ? props.picked.filter((id) => id !== agent.id)
                      : [...props.picked, agent.id],
                  ),
              }
            : {
                selected: props.selectedId === agent.id,
                onSelect: () => props.onSelect(agent.id),
              })}
        />
      );
    })}
  </>
);

/** The buttons beside the search box: Select (agents only, for bulk edit) and New. */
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
    {section === 'agents' ? (
      <Tooltip content="Tick several agents and edit them together. Nothing saves until you review it.">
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
    ) : null}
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
 * chips. Agents can switch to multi-select for bulk edit.
 */
export const LibrarySidebar = (props: LibrarySidebarProps): ReactElement => {
  const { section, onSectionChange, bulk } = props;
  const agents = useAgents();
  const rules = useRules();
  const runbooks = useRunbooks();
  const [search, setSearch] = useState('');
  const [agentChip, setAgentChip] = useState<AgentChip>('all');
  const [ruleChip, setRuleChip] = useState<RuleChip>('all');
  const [runbookChip, setRunbookChip] = useState<RunbookChip>('all');
  const agentRows = byName(filterAgents(agents.data ?? [], search, agentChip));
  const ruleRows = byName(filterRules(rules.data ?? [], search, ruleChip));
  const runbookRows = byName(filterRunbooks(runbooks.data ?? [], search, runbookChip));
  const isBulk = bulk && section === 'agents';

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
        ['ALWAYS', 'Always', 'In the prompt from the first message'],
        ['GLOB', 'Glob', 'Sent when the agent touches a matching file'],
        ['RELEVANCE', 'Relevance', 'Sent with a message a model judges it applies to'],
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
          title={rule.name}
          trailing={formatTokens(rule.contentTokens)}
          meta={`${ruleScope(rule)} · ${agentsLabel(rule.agentCount)}`}
          selected={props.selectedId === rule.id}
          onSelect={() => props.onSelect(rule.id)}
        />
      )),
    runbooks:
      listStatus(runbooks, 'runbooks', runbookRows.length, props.onNew) ??
      runbookRows.map((runbook: Runbook) => (
        <ListItem
          key={runbook.id}
          title={runbook.name}
          trailing={formatTokens(runbook.contentTokens)}
          meta={runbook.description}
          selected={props.selectedId === runbook.id}
          onSelect={() => props.onSelect(runbook.id)}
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
            placeholder={`Search ${section}`}
            aria-label={`Search ${section}`}
            className="flex-1"
          />
          <SectionActions
            section={section}
            bulk={bulk}
            canSelect={(agents.data?.length ?? 0) > 0}
            onBulkChange={props.onBulkChange}
            onNew={props.onNew}
          />
        </div>
        <div role="group" aria-label={`Filter ${section}`} className="flex flex-wrap gap-0.5">
          {chips[section]}
        </div>
      </div>
      {isBulk ? (
        <BulkBar
          selected={props.picked.length}
          total={agentRows.length}
          staged={props.stagedCount}
          onSelectAll={() => props.onPickedChange(agentRows.map((agent) => agent.id))}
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
