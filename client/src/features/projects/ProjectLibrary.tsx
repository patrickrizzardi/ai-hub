import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { SearchBox } from '@/components/ui/SearchBox';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';

import { useProjectAgents, useRules, useRunbooks } from '../library/api/queries';
import type { AgentDetailView, Project, Rule, Runbook } from '../library/api/types';
import { useAgentDetails } from '../library/bulk/BulkEditor';
import { AgentsInLibraryLink } from '../library/components/AgentsInLibraryLink';
import { ContentPreview, SortBar } from '../library/components/ListParts';
import type { RuleChip, SortColumn } from '../library/logic/libraryLists';
import { matchesSearch, ruleScope, sortedBy, triggerTips } from '../library/logic/libraryLists';

/*
 * The project's Library: the rules and runbooks its agents get, each with the agents here that get
 * it. Who gets an item is the server's answer (each agent's detail marks what it gets, by hand or
 * through a role, minus what it excludes); this column only gathers the answers of the project's
 * agents. Editing happens in the Library page, which a row's "Open in Library" link opens.
 */

type Kind = 'rules' | 'runbooks';

/** An agent of this project that gets an item, by name. */
interface Holder {
  readonly id: number;
  readonly name: string;
}

/** A rule or runbook with the agents of this project that get it. */
export interface Carried<Item> {
  readonly item: Item;
  readonly holders: ReadonlyArray<Holder>;
}

export interface ProjectItems {
  readonly rules: ReadonlyArray<Carried<Rule>>;
  readonly runbooks: ReadonlyArray<Carried<Runbook>>;
}

/** Who among `details` gets each rule or runbook of `items`; an item nobody here gets is left out. */
const carriedBy = <Item extends { id: number }>(
  items: ReadonlyArray<Item>,
  details: ReadonlyArray<AgentDetailView>,
  kind: Kind,
): Array<Carried<Item>> => {
  const holders = new Map<number, Array<Holder>>();
  for (const detail of details) {
    for (const group of detail[kind].groups) {
      for (const entry of group.items) {
        if (entry.attached) {
          holders.set(entry.id, [
            ...(holders.get(entry.id) ?? []),
            { id: detail.id, name: detail.name },
          ]);
        }
      }
    }
  }
  return items.flatMap((item) => {
    const here = holders.get(item.id);
    return here === undefined ? [] : [{ item, holders: here }];
  });
};

/** Waiting for the lists, the project's agents loaded with none attached, or what they get. */
export type ProjectLibraryState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string; readonly retry: () => void }
  | { readonly kind: 'noAgents' }
  | { readonly kind: 'ready'; readonly items: ProjectItems };

/**
 * What the project's agents get, read from the agents list (who is attached), each agent's detail
 * (what it gets) and the rules and runbooks lists (the rows themselves). The right column reads it
 * once for the tab's count and hands it to the list.
 */
export const useProjectLibrary = (projectId: number): ProjectLibraryState => {
  const agents = useProjectAgents(projectId);
  const details = useAgentDetails((agents.data ?? []).map((agent) => agent.id));
  const rules = useRules();
  const runbooks = useRunbooks();
  const reads = [agents, rules, runbooks, ...details];
  const failed = reads.find((read) => read.isError);
  if (failed !== undefined) {
    return {
      kind: 'failed',
      message: failed.error.message,
      retry: () => {
        for (const read of reads) {
          if (read.isError) {
            inBackground(read.refetch());
          }
        }
      },
    };
  }
  if (agents.data !== undefined && agents.data.length === 0) {
    return { kind: 'noAgents' };
  }
  const loaded = details.flatMap((detail) => (detail.data === undefined ? [] : [detail.data]));
  if (
    agents.data === undefined ||
    rules.data === undefined ||
    runbooks.data === undefined ||
    loaded.length < details.length
  ) {
    return { kind: 'loading' };
  }
  return {
    kind: 'ready',
    items: {
      rules: carriedBy(rules.data, loaded, 'rules'),
      runbooks: carriedBy(runbooks.data, loaded, 'runbooks'),
    },
  };
};

/** The number on the Library tab: every rule and runbook the project's agents get. */
export const libraryCount = (state: ProjectLibraryState): number | undefined => {
  if (state.kind === 'noAgents') {
    return 0;
  }
  return state.kind === 'ready'
    ? state.items.rules.length + state.items.runbooks.length
    : undefined;
};

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

const ruleColumns: ReadonlyArray<SortColumn<Carried<Rule>>> = [
  { key: 'name', label: 'Name', kind: 'text', value: (row) => row.item.name },
  { key: 'trigger', label: 'Trigger', kind: 'text', value: (row) => row.item.trigger.by },
  {
    key: 'tokens',
    label: 'Tokens',
    kind: 'number',
    value: (row) => row.item.contentTokens ?? Number.NaN,
  },
  { key: 'agents', label: 'Agents', kind: 'number', value: (row) => row.holders.length },
];
const runbookColumns: ReadonlyArray<SortColumn<Carried<Runbook>>> = [
  { key: 'name', label: 'Name', kind: 'text', value: (row) => row.item.name },
  {
    key: 'tokens',
    label: 'Tokens',
    kind: 'number',
    value: (row) => row.item.contentTokens ?? Number.NaN,
  },
  { key: 'agents', label: 'Agents', kind: 'number', value: (row) => row.holders.length },
];

const byNameSort: SortState = { key: 'name', direction: 'asc' };

const ruleChips: ReadonlyArray<{ value: RuleChip; label: string; tip?: string }> = [
  { value: 'all', label: 'Any trigger' },
  { value: 'ALWAYS', label: 'Always', tip: triggerTips.ALWAYS },
  { value: 'GLOB', label: 'Glob', tip: triggerTips.GLOB },
  { value: 'RELEVANCE', label: 'Relevance', tip: triggerTips.RELEVANCE },
];

const triggerTones = { ALWAYS: 'text-acc', GLOB: 'text-acc-2', RELEVANCE: 'text-warn' } as const;

/** One rule or runbook: a row that opens to its description, a preview and a link to its editor. */
const ItemRow = ({
  kind,
  row,
  project,
  open,
  onToggle,
}: {
  readonly kind: Kind;
  readonly row: Carried<Rule> | Carried<Runbook>;
  readonly project: Project;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement => {
  const { item, holders } = row;
  const trigger = 'trigger' in item ? item.trigger.by : null;
  const meta =
    'trigger' in item
      ? `${ruleScope(item)} · ${plural(holders.length, 'agent')}`
      : item.description;
  return (
    <li className="mx-2 rounded-control">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cx(
          'grid w-full cursor-pointer grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 rounded-control border-0 bg-transparent px-2.5 py-2 text-left',
          open
            ? 'rounded-l-none bg-hover shadow-[inset_2px_0_0_var(--color-acc)]'
            : 'hover:bg-surface-2',
        )}
      >
        <span
          aria-hidden
          className={cx(
            'row-span-2 self-start pt-1 font-mono text-[10.5px] leading-none font-medium',
            trigger === null ? 'text-dim' : triggerTones[trigger],
          )}
        >
          {trigger?.slice(0, 3) ?? ''}
        </span>
        <span className="min-w-0 truncate text-row leading-[1.3] font-medium text-fg">
          {item.name}
        </span>
        <span className="font-mono text-small leading-none text-dim tabular-nums">
          {formatTokens(item.contentTokens)}
        </span>
        <span className="col-[2/span_2] truncate text-small leading-[1.3] text-faint">{meta}</span>
      </button>
      {open ? (
        <div className="mb-1.5 ml-[38px] grid gap-2 border-b border-line px-2.5 pt-2 pb-2.5 text-label leading-normal text-dim">
          <span>{item.description}</span>
          <ContentPreview text={item.content} />
          <div className="flex justify-between gap-2.5 text-small leading-normal text-faint">
            <span>
              {holders.map((holder) => holder.name).join(', ')}{' '}
              {holders.length === 1 ? 'gets' : 'get'} it in {project.name}
            </span>
            <Link
              to={`/library?section=${kind}&id=${item.id}`}
              className="text-label whitespace-nowrap text-acc hover:text-acc-2"
            >
              Open in Library →
            </Link>
          </div>
        </div>
      ) : null}
    </li>
  );
};

/** The list's message when it shows no rows: nothing carried yet, or nothing left by the filters. */
const NoRows = ({
  kind,
  carried,
  project,
}: {
  readonly kind: Kind;
  readonly carried: number;
  readonly project: Project;
}): ReactElement =>
  carried === 0 ? (
    <EmptyState
      title={`No agent in ${project.name} gets a ${kind === 'rules' ? 'rule' : 'runbook'}`}
      description={`Give this project's agents ${kind} in the Library, by hand on the agent or through a role it has.`}
    />
  ) : (
    <EmptyState title={`No ${kind} match`} description="Clear the search or pick another filter." />
  );

/**
 * The Library tab of the project's right column: Rules or Runbooks, a search, the trigger chips
 * for rules, the sort row and the rows. A project with no agents explains how to attach some.
 */
export const ProjectLibrary = ({
  project,
  state,
}: {
  readonly project: Project;
  readonly state: ProjectLibraryState;
}): ReactElement => {
  const [kind, setKind] = useState<Kind>('rules');
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<RuleChip>('all');
  const [sorts, setSorts] = useState<Readonly<Record<Kind, SortState>>>({
    rules: byNameSort,
    runbooks: byNameSort,
  });
  const [openKey, setOpenKey] = useState<string | null>(null);

  if (state.kind === 'loading') {
    return <Spinner className="m-auto" label="Loading the project's Library" />;
  }
  if (state.kind === 'failed') {
    return (
      <EmptyState
        className="flex-1"
        title="The Library could not be loaded"
        description={state.message}
        action={
          <Button variant="secondary" onClick={state.retry}>
            Try again
          </Button>
        }
      />
    );
  }
  if (state.kind === 'noAgents') {
    return (
      <EmptyState
        className="flex-1"
        title={`No agents in ${project.name} yet`}
        description={`The Library here lists the rules and runbooks of this project's agents. Attach an agent on its Projects tab in the Library.`}
        action={<AgentsInLibraryLink />}
      />
    );
  }

  const { items } = state;
  const rows: ReadonlyArray<Carried<Rule> | Carried<Runbook>> =
    kind === 'rules'
      ? sortedBy(
          items.rules.filter(
            ({ item }) =>
              (chip === 'all' || item.trigger.by === chip) &&
              matchesSearch(search, item.name, item.description),
          ),
          ruleColumns,
          sorts.rules,
        )
      : sortedBy(
          items.runbooks.filter(({ item }) => matchesSearch(search, item.name, item.description)),
          runbookColumns,
          sorts.runbooks,
        );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid flex-none gap-2 px-3 pt-2.5 pb-1.5">
        <SegmentedControl<Kind>
          aria-label="Library section"
          framed
          className="justify-self-start"
          value={kind}
          onValueChange={(next) => {
            setKind(next);
            setOpenKey(null);
          }}
          segments={[
            { value: 'rules', label: `Rules ${items.rules.length}` },
            { value: 'runbooks', label: `Runbooks ${items.runbooks.length}` },
          ]}
        />
        <SearchBox
          value={search}
          onValueChange={setSearch}
          placeholder={`Search ${kind}`}
          aria-label={`Search ${kind}`}
        />
        {kind === 'rules' ? (
          <div role="group" aria-label="Filter rules" className="flex flex-wrap gap-0.5">
            {ruleChips.map((option) => (
              <FilterChip
                key={option.value}
                pressed={chip === option.value}
                onPressedChange={() => setChip(option.value)}
                {...(option.tip === undefined ? {} : { tip: option.tip })}
              >
                {option.label}
              </FilterChip>
            ))}
          </div>
        ) : null}
      </div>
      <div className="flex-none px-3 pb-1">
        <SortBar
          noun={kind}
          columns={kind === 'rules' ? ruleColumns : runbookColumns}
          sort={sorts[kind]}
          onSortChange={(next) => setSorts({ ...sorts, [kind]: next })}
        />
      </div>
      {rows.length === 0 ? (
        <NoRows kind={kind} carried={items[kind].length} project={project} />
      ) : (
        <ul
          aria-label={kind === 'rules' ? 'Rules' : 'Runbooks'}
          className="m-0 grid min-h-0 flex-1 list-none content-start overflow-auto p-0 pb-2"
        >
          {rows.map((row) => {
            const key = `${kind}:${row.item.id}`;
            return (
              <ItemRow
                key={key}
                kind={kind}
                row={row}
                project={project}
                open={openKey === key}
                onToggle={() => setOpenKey(openKey === key ? null : key)}
              />
            );
          })}
        </ul>
      )}
    </div>
  );
};
