import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button, buttonClasses } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { SearchBox } from '@/components/ui/SearchBox';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';

import { useRules, useRunbooks } from '../library/api/queries';
import type { Project, Rule, Runbook } from '../library/api/types';
import { ContentPreview, SortBar } from '../library/components/ListParts';
import type { RuleChip, SortColumn } from '../library/logic/libraryLists';
import { matchesSearch, ruleScope, sortedBy, triggerTips } from '../library/logic/libraryLists';

/*
 * The project's Library: the rules and runbooks that belong to this project, each reaching every
 * session in it whichever agent runs. Global items, which agents get by role or by hand wherever
 * they work, live in the Library page and are not listed here. The rows are the Library's own
 * lists narrowed to this project, so a save, a "row updated" push or a reload changes them here at
 * once. Writing happens in the Library page's editor: New opens it with this project set, and a
 * row's "Open in Library" opens the item there.
 */

type Kind = 'rules' | 'runbooks';

export interface ProjectItems {
  readonly rules: ReadonlyArray<Rule>;
  readonly runbooks: ReadonlyArray<Runbook>;
}

/** Waiting for the lists, a failed read, or this project's own rules and runbooks. */
export type ProjectLibraryState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string; readonly retry: () => void }
  | { readonly kind: 'ready'; readonly items: ProjectItems };

/**
 * The project's own rules and runbooks: the Library's lists (GET /rules and /runbooks, which carry
 * every item's projectId) narrowed to this project. The right column reads it once for the tab's
 * count and hands it to the list.
 */
export const useProjectLibrary = (projectId: number): ProjectLibraryState => {
  const rules = useRules();
  const runbooks = useRunbooks();
  const failed = [rules, runbooks].find((read) => read.isError);
  if (failed !== undefined) {
    return {
      kind: 'failed',
      message: failed.error.message,
      retry: () => {
        for (const read of [rules, runbooks]) {
          if (read.isError) {
            inBackground(read.refetch());
          }
        }
      },
    };
  }
  if (rules.data === undefined || runbooks.data === undefined) {
    return { kind: 'loading' };
  }
  return {
    kind: 'ready',
    items: {
      rules: rules.data.filter((rule) => rule.projectId === projectId),
      runbooks: runbooks.data.filter((runbook) => runbook.projectId === projectId),
    },
  };
};

/** The number on the Library tab: every rule and runbook of the project. */
export const libraryCount = (state: ProjectLibraryState): number | undefined =>
  state.kind === 'ready' ? state.items.rules.length + state.items.runbooks.length : undefined;

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

const ruleColumns: ReadonlyArray<SortColumn<Rule>> = [
  { key: 'name', label: 'Name', kind: 'text', value: (row) => row.name },
  { key: 'trigger', label: 'Trigger', kind: 'text', value: (row) => row.trigger.by },
  {
    key: 'tokens',
    label: 'Tokens',
    kind: 'number',
    value: (row) => row.contentTokens ?? Number.NaN,
  },
  { key: 'agents', label: 'Agents', kind: 'number', value: (row) => row.agentCount },
];
const runbookColumns: ReadonlyArray<SortColumn<Runbook>> = [
  { key: 'name', label: 'Name', kind: 'text', value: (row) => row.name },
  {
    key: 'tokens',
    label: 'Tokens',
    kind: 'number',
    value: (row) => row.contentTokens ?? Number.NaN,
  },
  { key: 'agents', label: 'Agents', kind: 'number', value: (row) => row.agentCount },
];

const byNameSort: SortState = { key: 'name', direction: 'asc' };

const ruleChips: ReadonlyArray<{ value: RuleChip; label: string; tip?: string }> = [
  { value: 'all', label: 'Any trigger' },
  { value: 'ALWAYS', label: 'Always', tip: triggerTips.ALWAYS },
  { value: 'GLOB', label: 'Glob', tip: triggerTips.GLOB },
  { value: 'RELEVANCE', label: 'Relevance', tip: triggerTips.RELEVANCE },
];

const triggerTones = { ALWAYS: 'text-acc', GLOB: 'text-acc-2', RELEVANCE: 'text-warn' } as const;

const singular: Record<Kind, 'rule' | 'runbook'> = { rules: 'rule', runbooks: 'runbook' };

/** Where the Library page opens a new item of this kind already set to this project. */
const newItemPath = (kind: Kind, project: Project): string =>
  `/library?section=${kind}&id=new&projectId=${project.id}`;

/** New, as a link: the Library page's editor opens on a new rule or runbook of this project. */
const NewItem = ({
  kind,
  project,
  variant,
}: {
  readonly kind: Kind;
  readonly project: Project;
  /** `secondary` is the toolbar's short New; `primary` the empty state's New rule. */
  readonly variant: 'secondary' | 'primary';
}): ReactElement => (
  <Tooltip content={`Make a ${singular[kind]} that every session in ${project.name} gets`}>
    <Link
      to={newItemPath(kind, project)}
      aria-label={`New ${singular[kind]}`}
      className={cx(buttonClasses(variant, 'sm'), 'no-underline')}
    >
      {variant === 'secondary' ? 'New' : `New ${singular[kind]}`}
    </Link>
  </Tooltip>
);

/** One rule or runbook: a row that opens to its description, a preview and a link to its editor. */
const ItemRow = ({
  kind,
  item,
  project,
  open,
  onToggle,
}: {
  readonly kind: Kind;
  readonly item: Rule | Runbook;
  readonly project: Project;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement => {
  const trigger = 'trigger' in item ? item.trigger.by : null;
  const meta =
    'trigger' in item
      ? `${ruleScope(item)} · ${plural(item.agentCount, 'agent')}`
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
              {plural(item.agentCount, 'agent')} in {project.name}{' '}
              {item.agentCount === 1 ? 'gets' : 'get'} it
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

/** The line saying where the global rules and runbooks are, since this tab lists none of them. */
const GlobalNote = ({ kind }: { readonly kind: Kind }): ReactElement => (
  <p className="m-0 flex-none border-t border-line px-4 py-2.5 text-small leading-normal text-faint">
    Global {kind}, which agents get by role or by hand wherever they work, live in the{' '}
    <Link to={`/library?section=${kind}`} className="text-acc hover:text-acc-2">
      Library
    </Link>
    .
    {kind === 'rules'
      ? " Project rules also sync with the repo's .claude/rules folder: each save is sent there (in one rules-sync pull request, or a merge request when the project has no GitHub repository), and rules added there show up here. If both sides change a rule, a conflict card appears in your Inbox."
      : null}
  </p>
);

/**
 * The Library tab of the project's right column: Rules or Runbooks with New, a search, the trigger
 * chips for rules, the sort row and the rows, then where the global ones live. A project with none
 * says what a project item is and offers New.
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

  const { items } = state;
  const rows: ReadonlyArray<Rule | Runbook> =
    kind === 'rules'
      ? sortedBy(
          items.rules.filter(
            (item) =>
              (chip === 'all' || item.trigger.by === chip) &&
              matchesSearch(search, item.name, item.description),
          ),
          ruleColumns,
          sorts.rules,
        )
      : sortedBy(
          items.runbooks.filter((item) => matchesSearch(search, item.name, item.description)),
          runbookColumns,
          sorts.runbooks,
        );
  const none = items[kind].length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid flex-none gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex items-center gap-2">
          <SegmentedControl<Kind>
            aria-label="Library section"
            framed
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
          <span className="flex-1" />
          {none ? null : <NewItem kind={kind} project={project} variant="secondary" />}
        </div>
        {none ? null : (
          <>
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
          </>
        )}
      </div>
      {none ? (
        <EmptyState
          className="flex-1"
          title={`No ${kind} in ${project.name} yet`}
          description={`A ${singular[kind]} made here reaches every session in ${project.name}, whichever agent runs it, and no session anywhere else.${
            kind === 'rules'
              ? " It is also written to the repo's .claude/rules folder, and rules already there are imported."
              : ''
          }`}
          action={<NewItem kind={kind} project={project} variant="primary" />}
        />
      ) : (
        <>
          <div className="flex-none px-3 pb-1">
            <SortBar
              noun={kind}
              columns={kind === 'rules' ? ruleColumns : runbookColumns}
              sort={sorts[kind]}
              onSortChange={(next) => setSorts({ ...sorts, [kind]: next })}
            />
          </div>
          {rows.length === 0 ? (
            <EmptyState
              className="flex-1"
              title={`No ${kind} match`}
              description="Clear the search or pick another filter."
            />
          ) : (
            <ul
              aria-label={kind === 'rules' ? 'Rules' : 'Runbooks'}
              className="m-0 grid min-h-0 flex-1 list-none content-start overflow-auto p-0 pb-2"
            >
              {rows.map((item) => {
                const key = `${kind}:${item.id}`;
                return (
                  <ItemRow
                    key={key}
                    kind={kind}
                    item={item}
                    project={project}
                    open={openKey === key}
                    onToggle={() => setOpenKey(openKey === key ? null : key)}
                  />
                );
              })}
            </ul>
          )}
        </>
      )}
      <GlobalNote kind={kind} />
    </div>
  );
};
