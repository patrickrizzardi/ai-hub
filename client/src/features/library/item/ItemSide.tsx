import { plural } from '@/lib/words';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { DenseRow } from '@/components/ui/DenseRow';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import type { SortState } from '@/lib/sort';
import { byName } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';

import type { Agent, ItemAgent, ItemKind, Rule, Runbook } from '../api/types';
import { useAgents, useBulkSave, useItemAgents, useProjects } from '../api/queries';
import type { SortColumn } from '../logic/libraryLists';
import { matchesSearch, sortedBy } from '../logic/libraryLists';
import { ListToolbar, NameCell, SortBar } from '../components/ListParts';
import { PanelFigure, PanelSection } from '../components/PanelFigure';

const costNotes: Record<Rule['trigger']['by'], string> = {
  ALWAYS: 'on every turn of every agent using it',
  GLOB: 'only when a matching file is touched',
  RELEVANCE: 'only when picked as relevant',
};

/*
 * Who gets an item, and why, is what the server answers (GET /rules/:id/agents and
 * /runbooks/:id/agents): by hand, or through a shared role the agent has not excluded. The client
 * never works it out from roles itself, so the panel, the sidebar's count and the agent's own
 * tabs cannot disagree.
 */

/**
 * How an agent gets the item, in a few words: "by hand", "via qa", or both; a project item's
 * agents get it neither way, but by being attached to its project.
 */
const sourceOf = (entry: ItemAgent): string => {
  const ways = [
    ...(entry.byHand ? ['by hand'] : []),
    ...entry.viaRoles.map((role) => `via ${role.name}`),
  ];
  return ways.length === 0 ? 'via its project' : ways.join(' · ');
};

const Source = ({ entry }: { readonly entry: ItemAgent | undefined }): ReactElement | null =>
  entry === undefined ? null : (
    <span className="flex-none truncate text-label text-faint">{sourceOf(entry)}</span>
  );

type Chip = 'all' | 'on' | 'off';

/** The agent list's columns: the agent, and how it gets the item (none while it does not). */
const agentColumns = (using: ReadonlyMap<number, ItemAgent>): ReadonlyArray<SortColumn<Agent>> => [
  { key: 'name', label: 'Agent', kind: 'text', value: (agent) => agent.name },
  {
    key: 'how',
    label: 'How it gets it',
    kind: 'text',
    value: (agent) => {
      const entry = using.get(agent.id);
      return entry === undefined ? '' : sourceOf(entry);
    },
  },
];

/** What the box does for one agent, by how it gets the item now. */
const boxTip = (entry: ItemAgent | undefined, agent: string): string => {
  if (entry === undefined) {
    return `Tick to attach it to ${agent} by hand.`;
  }
  return entry.viaRoles.length > 0
    ? `Gets it through a role. Untick to exclude it from ${agent} only.`
    : `Attached by hand. Untick to detach it from ${agent}.`;
};

/**
 * Every agent with a box for whether it gets the item, and who gets it. A tick saves at once for
 * that one agent through the bulk endpoint, the same change the agent's own tab makes: attach by
 * hand, or untick to detach (excluding it where a role brings it).
 */
const UsedBy = ({
  kind,
  itemId,
  projectId,
}: {
  readonly kind: ItemKind;
  readonly itemId: number;
  /** The project a project item belongs to; null for a global item. */
  readonly projectId: number | null;
}): ReactElement => {
  const agents = useAgents();
  const projectName = useProjects().data?.find((project) => project.id === projectId)?.name;
  // a project item reaches every session in its project by itself: no agent is ticked onto it
  const locked =
    projectId === null
      ? null
      : `Every session in ${projectName ?? 'its project'} gets this ${kind}, whichever agent runs it. Attach an agent to the project, on its Projects tab, to give it this ${kind}.`;
  const users = useItemAgents(kind, itemId);
  const bulk = useBulkSave();
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [sort, setSort] = useState<SortState>({ key: 'name', direction: 'asc' });
  const using = new Map((users.data ?? []).map((entry) => [entry.id, entry]));
  const everyone = byName(agents.data ?? []);
  const columns = agentColumns(using);
  const shown = sortedBy(
    everyone.filter(
      (agent) =>
        (chip === 'all' || using.has(agent.id) === (chip === 'on')) &&
        matchesSearch(search, { id: agent.id }, agent.name, agent.description ?? ''),
    ),
    columns,
    sort,
  );
  const attach = (agentId: number, on: boolean): void => {
    const change = on ? { add: [itemId], remove: [] } : { add: [], remove: [itemId] };
    bulk.mutate({
      agentIds: [agentId],
      changes: kind === 'rule' ? { rules: change } : { runbooks: change },
    });
  };
  return (
    <PanelSection heading={`Used by · ${plural(using.size, 'agent')}`}>
      {agents.isPending || users.isPending ? (
        <Spinner size={14} label="Loading its agents" />
      ) : null}
      <ListToolbar
        noun="agents"
        search={search}
        onSearchChange={setSearch}
        chip={chip}
        onChipChange={setChip}
        chips={[
          { value: 'all', label: 'All', count: everyone.length },
          {
            value: 'on',
            label: 'Gets it',
            count: using.size,
            tip: `Agents that get this ${kind}, by role or by hand`,
          },
          {
            value: 'off',
            label: 'Does not',
            count: everyone.length - using.size,
            tip: `Agents that do not get this ${kind}, including ones that excluded it`,
          },
        ]}
      />
      <SortBar noun="agents" columns={columns} sort={sort} onSortChange={setSort} />
      <div role="table" aria-label={`Agents using this ${kind}`} className="grid">
        {shown.map((agent) => (
          <DenseRow
            key={agent.id}
            columns="16px minmax(0,1fr)"
            checked={using.has(agent.id)}
            checkboxDisabled={locked !== null || bulk.isPending}
            checkboxLabel={`${using.has(agent.id) ? 'Detach from' : 'Attach to'} ${agent.name}`}
            checkboxTip={locked ?? boxTip(using.get(agent.id), agent.name)}
            onCheckedChange={(on) => attach(agent.id, on)}
          >
            <NameCell
              name={agent.name}
              itemId={agent.id}
              on={using.has(agent.id)}
              notes={<Source entry={using.get(agent.id)} />}
            />
          </DenseRow>
        ))}
      </div>
      {bulk.isError ? <InlineNotice tone="warn">{bulk.error.message}</InlineNotice> : null}
      {!bulk.isError && locked !== null ? <InlineNotice>{locked}</InlineNotice> : null}
      {!bulk.isError && locked === null ? (
        <InlineNotice>Tick an agent to attach this {kind} to it.</InlineNotice>
      ) : null}
    </PanelSection>
  );
};

/** A rule's side panel: what it costs, and every agent with a box for whether it gets the rule. */
export const RuleSide = ({ rule }: { readonly rule: Rule }): ReactElement => (
  <>
    <PanelFigure
      heading="Token cost"
      figure={formatTokens(rule.contentTokens)}
      note={costNotes[rule.trigger.by]}
    />
    <UsedBy kind="rule" itemId={rule.id} projectId={rule.projectId} />
  </>
);

/**
 * A runbook's side panel: what it costs (its header goes in the prompt, its steps load when an
 * agent reads it) and every agent with a box for whether it gets the runbook.
 */
export const RunbookSide = ({ runbook }: { readonly runbook: Runbook }): ReactElement => (
  <>
    <PanelFigure
      heading="Token cost"
      figure={formatTokens(runbook.headerTokens)}
      note={`in every prompt of every agent using it, plus ${formatTokens(runbook.contentTokens)} for the steps when read`}
    />
    <UsedBy kind="runbook" itemId={runbook.id} projectId={runbook.projectId} />
  </>
);
