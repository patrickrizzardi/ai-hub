import type { ReactElement, ReactNode } from 'react';
import { Fragment, useState } from 'react';

import { Button } from '@/components/ui/Button';
import type { CheckState } from '@/components/ui/Checkbox';
import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { DenseHeaderRow, DenseList, DenseRow } from '@/components/ui/DenseRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { NoteTag } from '@/components/ui/NoteTag';
import { RoleChip } from '@/components/ui/RoleChip';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { TokenSummary } from '@/components/ui/TokenSummary';
import { Tooltip } from '@/components/ui/Tooltip';
import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';
import type {
  AgentRuleGroup,
  AgentRuleItem,
  AgentRunbookGroup,
  AgentRunbookItem,
} from '@shared/validation/AgentLibrary';

import type { Role } from '../api/types';
import type { AgentDraft, GroupKind } from '../logic/agentDraft';
import { isItemTicked } from '../logic/agentDraft';
import { matchesSearch, triggerTips } from '../logic/libraryLists';
import {
  attachColumns,
  ChevronCell,
  ContentPreview,
  FigureCell,
  LinkMark,
  ListToolbar,
  NameCell,
  RowDetails,
  ScopeCell,
  TagCell,
} from '../components/ListParts';

type Item = AgentRuleItem | AgentRunbookItem;
type Group = AgentRuleGroup | AgentRunbookGroup;
type State = 'on' | 'excl' | 'off';
type Chip = 'all' | State;

const isRule = (item: Item): item is AgentRuleItem => 'trigger' in item;

const triggerScope = {
  ALWAYS: 'every turn',
  GLOB: 'on a matching file',
  RELEVANCE: 'picked by relevance',
};

/** Where an item loads: a GLOB rule's own patterns when the rules list has them. */
const scopeOf = (item: Item, globs: ReadonlyMap<number, ReadonlyArray<string>>): string => {
  if (!isRule(item)) {
    return item.description;
  }
  const patterns = item.trigger === 'GLOB' ? globs.get(item.id) : undefined;
  return patterns === undefined ? triggerScope[item.trigger] : patterns.join(', ');
};

const sumTokens = (items: ReadonlyArray<Item>): number =>
  items.reduce((total, item) => total + (item.tokens ?? 0), 0);

/** What a group header says and explains, by why its items are there. */
const groupText = (group: Group): { label: string; tip: string; source: ReactNode } => {
  const role = group.role?.name ?? '';
  if (group.kind === 'via') {
    return {
      label: `Via ${role}`,
      tip: `This agent has the ${role} role, so everything with that role attaches automatically, including ones added later. Untick a row to exclude it from this agent only.`,
      source: (
        <span className="rounded-chip bg-acc-soft px-[7px] py-[3px] font-sans text-meta text-acc">
          role · new ones join automatically
        </span>
      ),
    };
  }
  if (group.kind === 'hand') {
    return {
      label: 'Attached by hand',
      tip: 'Ticked directly on this agent. No role brings these in.',
      source: 'by hand',
    };
  }
  if (group.role === null) {
    return {
      label: 'No role',
      tip: 'Items with no role. Tick a row to attach it by hand.',
      source: 'no role',
    };
  }
  return {
    label: role,
    tip: `This agent does not have the ${role} role. Tick a row to attach it by hand, or give the agent the role to take them all.`,
    source: 'role · not on this agent',
  };
};

const checkLabels: Record<string, (name: string) => string> = {
  'on:via': (name) => `Exclude ${name} from this agent`,
  on: (name) => `Detach ${name}`,
  excl: (name) => `Include ${name} again`,
  off: (name) => `Attach ${name} by hand`,
};

const checkLabel = (state: State, group: GroupKind, name: string): string => {
  const label =
    checkLabels[state === 'on' && group === 'via' ? 'on:via' : state] ?? checkLabels['off'];
  return label === undefined ? name : label(name);
};

/** What a click on the row's box does, for a box that could be read two ways. */
const checkTips: Record<string, string> = {
  'on:via':
    'Attached through the role. Untick to exclude it from this agent only; other agents with the role keep it.',
  on: 'Attached by hand. Untick to detach it.',
  excl: 'Excluded from this agent. Tick to include it again.',
  off: 'Not on this agent. Tick to attach it by hand.',
};

const checkTip = (state: State, group: GroupKind): string =>
  checkTips[state === 'on' && group === 'via' ? 'on:via' : state] ?? '';

const groupCheck = (on: number, total: number): CheckState => {
  if (on === 0) {
    return false;
  }
  return on === total ? true : 'indeterminate';
};

interface Shared {
  readonly kind: 'rule' | 'runbook';
  readonly draft: AgentDraft;
  readonly roleName: ReadonlyMap<number, string>;
  readonly globs: ReadonlyMap<number, ReadonlyArray<string>>;
  /** The text of each rule or runbook by id, for the peek under an opened row. */
  readonly contents: ReadonlyMap<number, string>;
  readonly onToggle: (id: number, group: GroupKind) => void;
  readonly onOpen: (id: number) => void;
}

const stateOf = (draft: AgentDraft, kind: 'rule' | 'runbook', item: Item, group: Group): State => {
  if (isItemTicked(draft, kind, item.id, group.kind)) {
    return 'on';
  }
  return group.kind === 'via' ? 'excl' : 'off';
};

const ItemNotes = ({
  state,
  group,
  also,
}: {
  readonly state: State;
  readonly group: Group;
  readonly also: ReadonlyArray<string>;
}): ReactElement => {
  const role = group.role?.name ?? '';
  const alsoTip =
    group.kind === 'available'
      ? `Also has the ${also.join(' and ')} role.`
      : `The ${also.join(' and ')} role would attach this too. It is listed once, here, and counted once.`;
  return (
    <>
      {state === 'excl' ? (
        <NoteTag
          tone="warn"
          tip={`The ${role} role would attach this, but it is taken off this agent only. Other ${role} agents still get it. Tick to include it again.`}
        >
          excluded
        </NoteTag>
      ) : null}
      {also.length > 0 ? (
        <NoteTag tone="outline" tip={alsoTip}>
          also {also.join(', ')}
        </NoteTag>
      ) : null}
    </>
  );
};

const ItemRow = ({
  item,
  group,
  opened,
  onOpenedChange,
  shared,
}: {
  readonly item: Item;
  readonly group: Group;
  readonly opened: boolean;
  readonly onOpenedChange: (opened: boolean) => void;
  readonly shared: Shared;
}): ReactElement => {
  const state = stateOf(shared.draft, shared.kind, item, group);
  const also = item.alsoRoleIds.map((roleId) => shared.roleName.get(roleId) ?? String(roleId));
  return (
    <>
      <DenseRow
        columns={attachColumns}
        indent
        checked={state === 'on'}
        onCheckedChange={() => shared.onToggle(item.id, group.kind)}
        checkboxLabel={checkLabel(state, group.kind, item.name)}
        checkboxTip={checkTip(state, group.kind)}
        expanded={opened}
        onSelect={() => onOpenedChange(!opened)}
      >
        <NameCell
          name={item.name}
          on={state === 'on'}
          struck={state === 'excl'}
          notes={<ItemNotes state={state} group={group} also={also} />}
        />
        <TagCell
          tag={isRule(item) ? item.trigger : 'header'}
          tip={
            isRule(item)
              ? triggerTips[item.trigger]
              : 'Its header is in the prompt; the steps load when read'
          }
        />
        <ScopeCell prose={!isRule(item)}>{scopeOf(item, shared.globs)}</ScopeCell>
        <FigureCell>{formatTokens(item.tokens)}</FigureCell>
        <ChevronCell open={opened} />
      </DenseRow>
      {opened ? (
        <RowDetails>
          <span>{item.description}</span>
          <ContentPreview text={shared.contents.get(item.id) ?? ''} />
          <Button
            variant="ghost"
            size="sm"
            className="w-fit px-0 text-acc hover:bg-transparent hover:text-acc-2"
            onClick={() => shared.onOpen(item.id)}
          >
            Open {shared.kind} ›
          </Button>
        </RowDetails>
      ) : null}
    </>
  );
};

const ItemGroup = ({
  group,
  rows,
  open,
  onOpenChange,
  onToggleGroup,
  shared,
}: {
  readonly group: Group;
  readonly rows: ReadonlyArray<Item>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleGroup: (ids: ReadonlyArray<number>, group: GroupKind, tick: boolean) => void;
  readonly shared: Shared;
}): ReactElement => {
  const [opened, setOpened] = useState<number | null>(null);
  const text = groupText(group);
  const on = group.items.filter((item) => stateOf(shared.draft, shared.kind, item, group) === 'on');
  const box =
    group.kind === 'via'
      ? { leading: <LinkMark /> }
      : {
          checkedTip:
            'Tick to attach every item in this group by hand; untick to detach them all. Items a role brings in are excluded instead.',
          checked: groupCheck(on.length, group.items.length),
          onCheckedChange: (tick: boolean): void =>
            onToggleGroup(
              group.items.map((item) => item.id),
              group.kind,
              tick,
            ),
        };
  return (
    <>
      <CollapsibleGroupHeader
        label={text.label}
        labelTip={text.tip}
        muted={group.kind === 'available'}
        open={open}
        onOpenChange={onOpenChange}
        {...box}
        source={text.source}
        count={
          group.kind === 'available'
            ? `${group.items.length} available`
            : `${on.length} of ${group.items.length} attached`
        }
        total={on.length > 0 ? formatTokens(sumTokens(on)) : ''}
      />
      {open
        ? rows.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              group={group}
              opened={opened === item.id}
              onOpenedChange={(next) => setOpened(next ? item.id : null)}
              shared={shared}
            />
          ))
        : null}
    </>
  );
};

/** A project the agent is attached to, with that project's own rules or runbooks. */
export interface ProjectItemGroup {
  readonly project: { readonly id: number; readonly name: string };
  readonly items: ReadonlyArray<Item>;
}

/** Why a project item's box cannot change, and where to change it. */
const projectLockTip = (kind: 'rule' | 'runbook', project: string): string =>
  `Injected automatically: this ${kind} belongs to ${project}, and every session this agent runs there gets it, whatever its roles. Change it in the Library, or on ${project}'s Library tab on the Projects page.`;

/**
 * A project's own rules or runbooks, shown on every agent attached to it: ticked and locked, as
 * the hub injects them into the agent's sessions in that project and the agent cannot drop them.
 * They load only in that project's sessions, so the tab's totals leave them out.
 */
const ProjectGroup = ({
  group,
  rows,
  shared,
}: {
  readonly group: ProjectItemGroup;
  readonly rows: ReadonlyArray<Item>;
  readonly shared: Shared;
}): ReactElement => {
  const [open, setOpen] = useState(true);
  const [opened, setOpened] = useState<number | null>(null);
  const tip = projectLockTip(shared.kind, group.project.name);
  return (
    <>
      <CollapsibleGroupHeader
        label={`In ${group.project.name}`}
        labelTip={`This agent is attached to ${group.project.name}. Every session it runs there also gets these, whatever its roles.`}
        open={open}
        onOpenChange={setOpen}
        checked
        checkedDisabled
        checkedTip={tip}
        source="project · injected"
        count={`${group.items.length} in its ${group.project.name} sessions`}
        total={formatTokens(sumTokens(group.items))}
      />
      {open
        ? rows.map((item) => (
            <Fragment key={item.id}>
              <DenseRow
                columns={attachColumns}
                indent
                checked
                checkboxDisabled
                checkboxLabel={`${item.name}, injected in ${group.project.name}`}
                checkboxTip={tip}
                expanded={opened === item.id}
                onSelect={() => setOpened(opened === item.id ? null : item.id)}
              >
                <NameCell name={item.name} on />
                <TagCell
                  tag={isRule(item) ? item.trigger : 'header'}
                  tip={
                    isRule(item)
                      ? triggerTips[item.trigger]
                      : 'Its header is in the prompt; the steps load when read'
                  }
                />
                <ScopeCell prose={!isRule(item)}>{scopeOf(item, shared.globs)}</ScopeCell>
                <FigureCell>{formatTokens(item.tokens)}</FigureCell>
                <ChevronCell open={opened === item.id} />
              </DenseRow>
              {opened === item.id ? (
                <RowDetails>
                  <span>{item.description}</span>
                  <ContentPreview text={shared.contents.get(item.id) ?? ''} />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-fit px-0 text-acc hover:bg-transparent hover:text-acc-2"
                    onClick={() => shared.onOpen(item.id)}
                  >
                    Open {shared.kind} ›
                  </Button>
                </RowDetails>
              ) : null}
            </Fragment>
          ))
        : null}
    </>
  );
};

const cellOf = (
  item: Item,
  key: string,
  globs: ReadonlyMap<number, ReadonlyArray<string>>,
): string | number => {
  if (key === 'tokens') {
    return item.tokens ?? Number.NaN;
  }
  if (key === 'trigger') {
    return isRule(item) ? item.trigger : 'header';
  }
  return key === 'scope' ? scopeOf(item, globs) : item.name;
};

const groupKey = (group: Group): string => `${group.kind}:${group.role?.id ?? 'none'}`;

interface RoleItemsTabProps {
  readonly kind: 'rule' | 'runbook';
  readonly groups: ReadonlyArray<Group>;
  readonly draft: AgentDraft;
  readonly roles: ReadonlyArray<Role>;
  /** A GLOB rule's patterns by id, from the rules list: the agent's groups carry only the trigger. */
  readonly globs: ReadonlyMap<number, ReadonlyArray<string>>;
  /** The text of each rule or runbook by id, for the peek under an opened row. */
  readonly contents: ReadonlyMap<number, string>;
  /** The roles the agent has as saved: the server grouped the tab by these. */
  readonly savedRoleIds: ReadonlyArray<number>;
  readonly onToggle: (id: number, group: GroupKind) => void;
  readonly onToggleGroup: (ids: ReadonlyArray<number>, group: GroupKind, tick: boolean) => void;
  readonly onOpen: (id: number) => void;
  /** Opens a new item, for a library that has none to attach. */
  readonly onNew: () => void;
  /** The own rules or runbooks of each project the agent is attached to, shown locked. */
  readonly projectGroups?: ReadonlyArray<ProjectItemGroup>;
}

/**
 * An agent's Rules or Runbooks tab, grouped by why each item is there, as the server returns it:
 * "Via <role>" for each of the agent's roles, "Attached by hand", then everything else by role.
 * Ticks change the draft; the editor's Save writes them.
 */
export const RoleItemsTab = ({
  kind,
  groups,
  draft,
  roles,
  globs,
  contents,
  savedRoleIds,
  onToggle,
  onToggleGroup,
  onOpen,
  onNew,
  projectGroups = [],
}: RoleItemsTabProps): ReactElement => {
  const noun = kind === 'rule' ? 'rules' : 'runbooks';
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [sort, setSort] = useState<SortState | null>(null);
  // groups whose open state the user flipped from its default (open, except "available")
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const roleName = new Map(roles.map((role) => [role.id, role.name]));
  const shared: Shared = { kind, draft, roleName, globs, contents, onToggle, onOpen };

  const all = groups.flatMap((group) => group.items.map((item) => ({ item, group })));
  const count = (state: State): number =>
    all.filter(({ item, group }) => stateOf(draft, kind, item, group) === state).length;
  const attached = all
    .filter(({ item, group }) => stateOf(draft, kind, item, group) === 'on')
    .map(({ item }) => item);
  const rolesChanged =
    savedRoleIds.length !== draft.roleIds.length ||
    draft.roleIds.some((roleId) => !savedRoleIds.includes(roleId));
  const header = (label: string, sortKey: string, numeric = false): ReactElement => (
    <SortableTableHeader
      label={label}
      sortKey={sortKey}
      kind={numeric ? 'number' : 'text'}
      sort={sort}
      onSortChange={setSort}
      {...(numeric ? { align: 'end' as const } : {})}
    />
  );

  if (all.length === 0 && projectGroups.length === 0) {
    return (
      <EmptyState
        className="h-full"
        title={`No ${noun} yet`}
        description={`Make one in the library, then attach it to this agent here, or give it a role the agent has.`}
        action={<Button onClick={onNew}>New {kind}</Button>}
      />
    );
  }

  return (
    <>
      <ListToolbar
        noun={noun}
        search={search}
        onSearchChange={setSearch}
        chip={chip}
        onChipChange={setChip}
        chips={[
          { value: 'all', label: 'All', count: all.length, tip: 'Everything in the library' },
          {
            value: 'on',
            label: 'Attached',
            count: count('on'),
            tip: 'On this agent, through a role or by hand',
          },
          {
            value: 'excl',
            label: 'Excluded',
            count: count('excl'),
            tip: 'Would come in through a role, but taken off this agent',
          },
          { value: 'off', label: 'Not attached', count: count('off'), tip: 'Not on this agent' },
        ]}
      />
      <TokenSummary>
        <Tooltip content="Roles this agent has. Anything given one of these roles attaches here automatically.">
          <span tabIndex={0}>
            Roles
            {draft.roleIds.length === 0 ? ' none' : null}
            {draft.roleIds.map((roleId) => (
              <span key={roleId} className="ml-[5px]">
                <RoleChip size="sm" name={roleName.get(roleId) ?? String(roleId)} />
              </span>
            ))}
          </span>
        </Tooltip>{' '}
        ·{' '}
        <Tooltip
          content={
            kind === 'rule'
              ? 'Every attached rule counted in full, including glob and relevance rules that load only when they fire.'
              : 'What the attached runbooks add to the first message: their headers. The steps load only when the agent reads one.'
          }
        >
          <span tabIndex={0}>
            <b>{attached.length}</b> attached · <b>{formatTokens(sumTokens(attached))}</b> tokens
          </span>
        </Tooltip>
        {count('excl') > 0 ? (
          <>
            {' '}
            · <b>{count('excl')}</b> excluded
          </>
        ) : null}
        {rolesChanged ? ' · role changes regroup this list once saved' : null}
      </TokenSummary>
      <DenseList label={kind === 'rule' ? 'Rules' : 'Runbooks'}>
        <DenseHeaderRow columns={attachColumns}>
          <span />
          {header(kind === 'rule' ? 'Rule' : 'Runbook', 'name')}
          {header(kind === 'rule' ? 'Trigger' : 'Loads', 'trigger')}
          {header(kind === 'rule' ? 'When it loads' : 'What it is for', 'scope')}
          {header('Tokens', 'tokens', true)}
          <span />
        </DenseHeaderRow>
        {groups.map((group) => {
          const key = groupKey(group);
          const shown = group.items.filter(
            (item) =>
              (chip === 'all' || stateOf(draft, kind, item, group) === chip) &&
              matchesSearch(search, item.name, item.description),
          );
          if (shown.length === 0) {
            return null;
          }
          const rows =
            sort === null
              ? shown
              : sortRows(
                  shown,
                  (item) => cellOf(item, sort.key, globs),
                  sort.key === 'tokens' ? 'number' : 'text',
                  sort.direction,
                );
          const openByDefault = group.kind !== 'available';
          return (
            <Fragment key={key}>
              <ItemGroup
                group={group}
                rows={rows}
                open={openByDefault !== flipped.has(key)}
                onOpenChange={() =>
                  setFlipped((previous) => {
                    const next = new Set(previous);
                    if (!next.delete(key)) {
                      next.add(key);
                    }
                    return next;
                  })
                }
                onToggleGroup={onToggleGroup}
                shared={shared}
              />
            </Fragment>
          );
        })}
        {chip === 'all' || chip === 'on'
          ? projectGroups.map((group) => {
              const rows = group.items.filter((item) =>
                matchesSearch(search, item.name, item.description),
              );
              return rows.length === 0 ? null : (
                <ProjectGroup
                  key={`project:${group.project.id}`}
                  group={group}
                  rows={rows}
                  shared={shared}
                />
              );
            })
          : null}
      </DenseList>
    </>
  );
};
