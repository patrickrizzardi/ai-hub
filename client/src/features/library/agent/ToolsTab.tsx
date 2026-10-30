import type { ReactElement } from 'react';
import { useState } from 'react';

import type { CheckState } from '@/components/ui/Checkbox';
import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { DenseHeaderRow, DenseList, DenseRow } from '@/components/ui/DenseRow';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { TokenSummary } from '@/components/ui/TokenSummary';
import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';
import { isHubTool } from '@shared/validation/Claude';
import type { Tool, ToolGroup } from '@shared/validation/ToolCatalog';

import {
  ChevronCell,
  ListToolbar,
  NameCell,
  RowDetails,
  ScopeCell,
  TagCell,
} from '../components/ListParts';
import { matchesSearch } from '../logic/libraryLists';

/** Tools have no token column this round (see the parked "Tools tab shows no token cost" entry). */
export const toolColumns = '16px minmax(140px,1.1fr) 92px minmax(0,1.5fr) 14px';

type Chip = 'all' | 'on' | 'builtin' | 'custom';

const groupCheck = (on: number, total: number): CheckState => {
  if (on === 0) {
    return false;
  }
  return on === total ? true : 'indeterminate';
};

/** Why a hub tool's box cannot be ticked here: the org chart's lines grant it, nothing else does. */
export const hubToolLockTip =
  'These tools are injected automatically based on the org lines drawn from one agent to another. Change the lines in the org chart to change them.';

const sourceLabel = { builtin: 'built-in', custom: 'custom' } as const;

const toggleTip = (on: boolean): string =>
  on ? 'Attached. Untick to detach it.' : 'Not attached. Tick to attach it.';

const ToolRow = ({
  tool,
  group,
  on,
  locked,
  onToggle,
}: {
  readonly tool: Tool;
  readonly group: ToolGroup;
  readonly on: boolean;
  /** A hub tool: granted by the org lines, so the box cannot change. */
  readonly locked: boolean;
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
        checkboxLabel={`${on ? 'Detach' : 'Attach'} ${tool.name}`}
        checkboxTip={locked ? hubToolLockTip : toggleTip(on)}
        expanded={open}
        onSelect={() => setOpen(!open)}
      >
        <NameCell name={tool.name} on={on} />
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
          {tool.description}.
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
  groups,
  tools,
  granted,
  onToolsChange,
}: {
  readonly groups: ReadonlyArray<ToolGroup>;
  readonly tools: ReadonlyArray<string>;
  /** The hub tools the agent's org lines grant, as the server reports them. */
  readonly granted: ReadonlyArray<string>;
  readonly onToolsChange: (names: ReadonlyArray<string>, attach: boolean) => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [sort, setSort] = useState<SortState | null>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  // a hub tool is on when the lines grant it; naming it in the agent's own list grants nothing
  const isOn = (name: string): boolean => (isHubTool(name) ? granted : tools).includes(name);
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
    return key === 'scope' ? tool.description : tool.name;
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
              matchesSearch(search, tool.name, tool.description),
          );
          if (shown.length === 0) {
            return null;
          }
          const rows =
            sort === null
              ? shown
              : sortRows(shown, (tool) => cell(tool, sort.key), 'text', sort.direction);
          const on = group.tools.filter((tool) => isOn(tool.name)).length;
          const lockedGroup = group.tools.every((tool) => isHubTool(tool.name));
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
                    ? hubToolLockTip
                    : 'Attaches every tool in this group, or detaches them all.'
                }
                checkedDisabled={lockedGroup}
                checked={groupCheck(on, group.tools.length)}
                onCheckedChange={(tick) =>
                  onToolsChange(
                    group.tools.filter((tool) => !isHubTool(tool.name)).map((tool) => tool.name),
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
                      locked={isHubTool(tool.name)}
                      onToggle={() => onToolsChange([tool.name], !tools.includes(tool.name))}
                    />
                  ))
                : null}
            </div>
          );
        })}
      </DenseList>
    </>
  );
};
