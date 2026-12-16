import type { ReactElement } from 'react';
import { useState } from 'react';

import type { CheckState } from '@/components/ui/Checkbox';
import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { DenseHeaderRow, DenseList, DenseRow } from '@/components/ui/DenseRow';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { TokenSummary } from '@/components/ui/TokenSummary';
import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';
import type { TaskStatus } from '@shared/validation/Board';
import {
  isAlwaysOnClaudeTool,
  isAttachedHubTool,
  isCiDerivedOn,
  isProofDerivedOn,
  isGitKitDefaultOn,
} from '@shared/validation/Claude';
import type { Tool, ToolGroup } from '@shared/validation/ToolCatalog';

import {
  ChevronCell,
  ListToolbar,
  NameCell,
  RowDetails,
  ScopeCell,
  TagCell,
} from '../components/ListParts';
import { boardLockTip } from '../logic/boardAccess';
import type { HeldTools } from '../logic/hubTools';
import {
  alwaysOnToolLockTip,
  attachedHubToolHint,
  ciDerivedLockTip,
  proofDerivedLockTip,
  cleanupSessionLockTip,
  gitKitLockTip,
  grantLockTip,
  hubToolLockTip,
  isGrantLockedHubTool,
  isToolOn,
  toolDetail,
} from '../logic/hubTools';
import { matchesSearch } from '../logic/libraryLists';
import { SshGrantGroup } from '../../hostAccess/components/SshGrantGroup';

/** Tools have no token column this round (see the parked "Tools tab shows no token cost" entry). */
export const toolColumns = '16px minmax(140px,1.1fr) 92px minmax(0,1.5fr) 14px';

type Chip = 'all' | 'on' | 'builtin' | 'custom';

const groupCheck = (on: number, total: number): CheckState => {
  if (on === 0) {
    return false;
  }
  return on === total ? true : 'indeterminate';
};

const sourceLabel = { builtin: 'built-in', custom: 'custom' } as const;

/** Why a group whose every tool is locked cannot change: each tool is held by the Board tab or by the org lines. */
const lockedGroupTip = (group: ToolGroup, held: HeldTools): string => {
  const byBoard = group.tools.some((tool) => held.has(tool.name));
  if (!byBoard) {
    const onlyCleanupSession = group.tools.every(
      (tool) => grantLockTip(tool.name) === cleanupSessionLockTip,
    );
    return onlyCleanupSession ? cleanupSessionLockTip : hubToolLockTip;
  }
  const byLines = group.tools.some((tool) => !held.has(tool.name));
  return byLines
    ? 'The org lines and the Board tab hold every tool in this group ticked, so its box cannot change.'
    : 'The Board tab holds every tool in this group ticked, so its box cannot change.';
};

const toggleTip = (on: boolean): string =>
  on ? 'Attached. Untick to detach it.' : 'Not attached. Tick to attach it.';

const ToolRow = ({
  tool,
  group,
  on,
  locked,
  lockTip,
  onToggle,
}: {
  readonly tool: Tool;
  readonly group: ToolGroup;
  readonly on: boolean;
  /** A tool the org lines or the board settings grant, so the box cannot change. */
  readonly locked: boolean;
  /** Why it is locked, naming the holder. */
  readonly lockTip: string;
  readonly onToggle: () => void;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DenseRow
        columns={toolColumns}
        indent
        checked={on}
        onCheckedChange={onToggle}
        checkboxDisabled={locked}
        checkboxLabel={`${on ? 'Detach' : 'Attach'} ${tool.label}`}
        checkboxTip={locked ? lockTip : toggleTip(on)}
        expanded={open}
        onSelect={() => setOpen(!open)}
      >
        <NameCell name={tool.label} detail={toolDetail(tool)} on={on} />
        <TagCell
          tag={on ? 'on' : 'off'}
          tip={on ? 'This agent can use the tool' : 'This agent cannot use the tool'}
        />
        <ScopeCell prose>{tool.description}</ScopeCell>
        <ChevronCell open={open} />
      </DenseRow>
      {open ? (
        <RowDetails>
          {group.source === 'custom'
            ? 'A hub tool, served by the hub itself. '
            : 'A built-in tool. '}
          {tool.description}.{isAttachedHubTool(tool.name) ? ` ${attachedHubToolHint}` : null}
        </RowDetails>
      ) : null}
    </>
  );
};

/**
 * The agent's Tools tab: every tool the catalog offers, grouped built-in or custom and then by
 * category. Each group folds away and has one checkbox for the whole group.
 */
export const ToolsTab = ({
  agentId,
  agentName,
  groups,
  tools,
  granted,
  held,
  grants,
  onToolsChange,
}: {
  readonly agentId: number;
  readonly agentName: string;
  readonly groups: ReadonlyArray<ToolGroup>;
  readonly tools: ReadonlyArray<string>;
  /** The hub tools the agent is granted, as the server reports them. */
  readonly granted: ReadonlyArray<string>;
  /** The tools the draft's board settings hold ticked, and which setting holds each. */
  readonly held: HeldTools;
  /** The draft's edit grants, which the tooltip of a tool they hold names. */
  readonly grants: ReadonlyArray<TaskStatus>;
  readonly onToolsChange: (names: ReadonlyArray<string>, attach: boolean) => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [sort, setSort] = useState<SortState | null>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  // a line-granted hub tool is on when the lines grant it, any other tool when the list names it
  const isOn = (name: string): boolean => isToolOn(name, tools, granted, held);
  // a tool is locked when the org lines or a cleanup session grant it, a board setting holds it, or
  // the git kit gives it to an agent holding Edit, Write or Bash, or the agent's CI tools give it ci_logs, watch_run and wait_for_run
  const isLocked = (name: string): boolean =>
    isAlwaysOnClaudeTool(name) ||
    isGrantLockedHubTool(name) ||
    held.has(name) ||
    isGitKitDefaultOn(name, tools) ||
    isCiDerivedOn(name, tools) ||
    isProofDerivedOn(name, tools);
  const lockTipOf = (name: string): string => {
    if (isAlwaysOnClaudeTool(name)) {
      return alwaysOnToolLockTip;
    }
    if (isGitKitDefaultOn(name, tools) && !isGrantLockedHubTool(name) && !held.has(name)) {
      return gitKitLockTip;
    }
    if (isCiDerivedOn(name, tools) && !held.has(name)) {
      return ciDerivedLockTip;
    }
    if (isProofDerivedOn(name, tools) && !held.has(name)) {
      return proofDerivedLockTip;
    }
    const by = held.get(name);
    return by === undefined || isGrantLockedHubTool(name)
      ? grantLockTip(name)
      : boardLockTip(by, grants);
  };
  const all = groups.flatMap((group) => group.tools.map((tool) => ({ tool, group })));
  const attached = all.filter(({ tool }) => isOn(tool.name)).length;
  const header = (label: string, sortKey: string): ReactElement => (
    <SortableTableHeader
      label={label}
      sortKey={sortKey}
      kind="text"
      sort={sort}
      onSortChange={setSort}
    />
  );
  const cell = (tool: Tool, key: string): string => {
    if (key === 'state') {
      return isOn(tool.name) ? 'on' : 'off';
    }
    return key === 'scope' ? tool.description : tool.label;
  };

  return (
    <>
      <ListToolbar
        noun="tools"
        search={search}
        onSearchChange={setSearch}
        chip={chip}
        onChipChange={setChip}
        chips={[
          { value: 'all', label: 'All', count: all.length },
          { value: 'on', label: 'Attached', count: attached },
          {
            value: 'builtin',
            label: 'Built-in',
            count: all.filter(({ group }) => group.source === 'builtin').length,
            tip: 'The tools the agent SDK ships',
          },
          {
            value: 'custom',
            label: 'Custom',
            count: all.filter(({ group }) => group.source === 'custom').length,
            tip: 'The hub’s own tools, served by the hub',
          },
        ]}
      />
      <TokenSummary>
        <b>{attached}</b> attached
      </TokenSummary>
      <DenseList label="Tools">
        <DenseHeaderRow columns={toolColumns}>
          <span />
          {header('Tool', 'name')}
          {header('State', 'state')}
          {header('What it does', 'scope')}
          <span />
        </DenseHeaderRow>
        {groups.map((group) => {
          const key = `${group.source}:${group.category}`;
          if (chip === 'builtin' || chip === 'custom') {
            if (group.source !== chip) {
              return null;
            }
          }
          const shown = group.tools.filter(
            (tool) =>
              (chip !== 'on' || isOn(tool.name)) &&
              matchesSearch(search, tool.label, tool.name, tool.description),
          );
          if (shown.length === 0) {
            return null;
          }
          const rows =
            sort === null
              ? shown
              : sortRows(shown, (tool) => cell(tool, sort.key), 'text', sort.direction);
          const on = group.tools.filter((tool) => isOn(tool.name)).length;
          const free = group.tools.filter((tool) => !isLocked(tool.name));
          const freeOn = free.filter((tool) => isOn(tool.name)).length;
          const lockedGroup = free.length === 0;
          const groupLockTip = lockedGroupTip(group, held);
          const open = !closed.has(key);
          return (
            <div key={key} role="rowgroup" aria-label={group.label} className="contents">
              <CollapsibleGroupHeader
                label={group.label}
                open={open}
                onOpenChange={(next) =>
                  setClosed((previous) => {
                    const copy = new Set(previous);
                    if (next) {
                      copy.delete(key);
                    } else {
                      copy.add(key);
                    }
                    return copy;
                  })
                }
                checkedTip={
                  lockedGroup
                    ? groupLockTip
                    : 'Attaches every tool in this group, or detaches them all.'
                }
                checkedDisabled={lockedGroup}
                checked={groupCheck(freeOn, free.length)}
                onCheckedChange={(tick) =>
                  onToolsChange(
                    free.map((tool) => tool.name),
                    tick,
                  )
                }
                source={
                  <span className={group.source === 'custom' ? 'text-acc-2' : undefined}>
                    {sourceLabel[group.source]}
                  </span>
                }
                count={`${on} of ${group.tools.length} attached`}
              />
              {open
                ? rows.map((tool) => (
                    <ToolRow
                      key={tool.name}
                      tool={tool}
                      group={group}
                      on={isOn(tool.name)}
                      locked={isLocked(tool.name)}
                      lockTip={lockTipOf(tool.name)}
                      onToggle={() => onToolsChange([tool.name], !tools.includes(tool.name))}
                    />
                  ))
                : null}
            </div>
          );
        })}
      </DenseList>
      <SshGrantGroup agentId={agentId} agentName={agentName} />
    </>
  );
};
