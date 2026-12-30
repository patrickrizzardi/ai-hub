import type { ReactElement } from 'react';

import { InlineNotice } from '@/components/ui/InlineNotice';
import { MixedValue } from '@/components/ui/MixedValue';
import { NoteTag } from '@/components/ui/NoteTag';
import { RoleChip } from '@/components/ui/RoleChip';
import { byName } from '@/lib/sort';
import { formatTokenDelta } from '@/lib/tokens';
import type { ToolGroup } from '@shared/validation/ToolCatalog';
import { claudeEffort, claudeModel, isAttachedHubTool } from '@shared/validation/Claude';

import type { Agent, BulkPreview, Project, Role, Rule, Runbook } from '../api/types';
import { projectPlace } from '../agent/ProjectsTab';
import {
  attachedHubToolHint,
  grantLockTip,
  isGrantLockedHubTool,
  toolDetail,
} from '../logic/hubTools';
import { ruleScope, sortRoles, triggerTips } from '../logic/libraryLists';
import type { ItemChange, ListField, Staged, StagedAction, StagedList } from '../logic/staged';
import { itemChange, nextItemChange, shownCheck } from '../logic/staged';
import { RolePicker } from '../roles/RolePicker';
import { useRoleOptions } from '../roles/useRoleOptions';
import type { BulkEntry, BulkGroupData } from './BulkList';
import { BulkList } from './BulkList';

export interface BulkContext {
  readonly agents: ReadonlyArray<Agent>;
  readonly staged: Staged;
  readonly dispatch: (action: StagedAction) => void;
}

const setItem =
  (dispatch: BulkContext['dispatch'], field: ListField, id: number | string) =>
  (change: ItemChange): void =>
    dispatch({ type: 'setItem', field, id, change });

/**
 * The roles of every selected item (agents, rules or runbooks): one chip for each role any of them
 * has, "2/3" on it, a half-ticked look for some, and a picker that stages a role onto all.
 */
export const BulkRoles = ({
  items,
  staged,
  dispatch,
}: {
  readonly items: ReadonlyArray<{ readonly roleIds: ReadonlyArray<number> }>;
  readonly staged: Staged;
  readonly dispatch: BulkContext['dispatch'];
}): ReactElement => {
  const { roles, usage } = useRoleOptions();
  const total = items.length;
  const shown = sortRoles(
    roles.filter(
      (role) =>
        items.some((item) => item.roleIds.includes(role.id)) || staged.roles.add.includes(role.id),
    ),
  );
  const have = (role: Role): number =>
    items.filter((item) => item.roleIds.includes(role.id)).length;
  return (
    <div className="grid gap-[7px]">
      <span className="text-label leading-none font-medium text-dim">Roles</span>
      <RolePicker
        aria-label={`Add a role to all ${total}`}
        placeholder={`Add a role to all ${total}`}
        roles={roles}
        usage={usage}
        selectedIds={[]}
        onPick={(roleId) => setItem(dispatch, 'roles', roleId)('add')}
        onRemove={() => undefined}
        chips={shown.map((role) => {
          const count = have(role);
          const change = itemChange(staged.roles, role.id);
          const check = shownCheck(change, count, total);
          return (
            <span key={role.id} className="inline-flex items-center gap-1">
              <RoleChip
                name={role.name}
                count={`${count}/${total}`}
                partial={check !== true}
                tip={
                  check === true
                    ? `On all ${total} after saving. Click to stage removing it from all.`
                    : `On ${count} of ${total} today. Click to stage giving it to all ${total}; click again to remove it from all; a third click keeps each as it is.`
                }
                onClick={() =>
                  setItem(dispatch, 'roles', role.id)(nextItemChange(change, count, total))
                }
              />
              {change === 'keep' ? null : (
                <NoteTag tone="accent">{change === 'add' ? '+ all' : '− all'}</NoteTag>
              )}
            </span>
          );
        })}
      />
    </div>
  );
};

/** Model, effort and roles across the selection; the definition stays per agent. */
export const BulkIdentity = ({ agents, staged, dispatch }: BulkContext): ReactElement => (
  <>
    <MixedValue
      label="Default model"
      values={agents.map((agent) => agent.defaultModel)}
      options={Object.values(claudeModel)}
      value={staged.defaultModel}
      onValueChange={(value) => dispatch({ type: 'setModel', value })}
    />
    <MixedValue
      label="Effort"
      values={agents.map((agent) => agent.defaultEffort)}
      options={Object.values(claudeEffort)}
      value={staged.defaultEffort}
      onValueChange={(value) => dispatch({ type: 'setEffort', value })}
    />
    <BulkRoles items={agents} staged={staged} dispatch={dispatch} />
    <div className="grid gap-[7px]">
      <span className="text-label leading-none font-medium text-dim">Definition</span>
      <InlineNotice
        boxed
        tip="Each agent has its own definition, so it is edited one agent at a time."
      >
        Each agent keeps its own definition. Open one agent to edit it.
      </InlineNotice>
    </div>
  </>
);

const changeCount = (staged: Staged, field: ListField): number =>
  staged[field].add.length + staged[field].remove.length;

/** What the staged changes do to each selected agent's prompt, as the server's preview counts it. */
const tokenNote = (preview: BulkPreview | undefined): string | null => {
  if (preview === undefined || preview.agents.length === 0) {
    return null;
  }
  const figures = preview.agents.map(({ delta }) => delta.upFront);
  const low = Math.min(...figures);
  const high = Math.max(...figures);
  const orMore = preview.agents.every(({ delta }) => delta.complete) ? '' : ' or more';
  if (low === 0 && high === 0) {
    return 'no change to any prompt';
  }
  return low === high
    ? `${formatTokenDelta(low)} tokens on each prompt${orMore}`
    : `${formatTokenDelta(low)} to ${formatTokenDelta(high)} tokens by agent${orMore}`;
};

const summaryOf = ({
  agents,
  staged,
  field,
  noun,
  tail = null,
}: {
  readonly agents: ReadonlyArray<Agent>;
  readonly staged: Staged;
  readonly field: ListField;
  readonly noun: string;
  readonly tail?: string | null;
}): ReactElement => (
  <>
    Ticks apply to all {agents.length} selected agents · <b>{changeCount(staged, field)}</b> {noun}{' '}
    change{changeCount(staged, field) === 1 ? '' : 's'} staged{tail === null ? '' : ` · ${tail}`}
  </>
);

/** Builds the list rows of one field: what a row shows of its item, plus its staged change. */
const entriesFor =
  (dispatch: BulkContext['dispatch'], field: ListField) =>
  <Id extends number | string>(
    base: Omit<BulkEntry, 'change' | 'onChange'>,
    list: StagedList<Id>,
    id: Id,
  ): BulkEntry => ({
    ...base,
    change: itemChange(list, id),
    onChange: setItem(dispatch, field, id),
  });

export const BulkTools = ({
  agents,
  staged,
  dispatch,
  groups,
}: BulkContext & { readonly groups: ReadonlyArray<ToolGroup> }): ReactElement => {
  const entry = entriesFor(dispatch, 'tools');
  const data: Array<BulkGroupData> = groups.map((group) => ({
    key: `${group.source}:${group.category}`,
    label: group.label,
    source: group.source === 'custom' ? <span className="text-acc-2">custom</span> : 'built-in',
    groupBox: group.tools.some((tool) => !isGrantLockedHubTool(tool.name)),
    entries: group.tools.map((tool) =>
      entry(
        {
          ...(isGrantLockedHubTool(tool.name) ? { locked: grantLockTip(tool.name) } : {}),
          id: tool.name,
          name: tool.label,
          ...(toolDetail(tool) === undefined ? {} : { detail: tool.name }),
          tag: '',
          scope: tool.description,
          prose: true,
          details: `${group.source === 'custom' ? 'A hub tool, served by the hub itself. ' : 'A built-in tool. '}${tool.description}.${isAttachedHubTool(tool.name) ? ` ${attachedHubToolHint}` : ''}`,
          preview: '',
          have: agents.filter((agent) => agent.tools.includes(tool.name)).length,
        },
        staged.tools,
        tool.name,
      ),
    ),
  }));
  const source =
    (name: string) =>
    (group: BulkGroupData): boolean =>
      group.key.startsWith(`${name}:`);
  return (
    <BulkList
      noun="tools"
      nameLabel="Tool"
      scopeLabel="What it does"
      groups={data}
      total={agents.length}
      summary={summaryOf({ agents, staged, field: 'tools', noun: 'tool' })}
      extraChips={[
        {
          value: 'builtin',
          label: 'Built-in',
          tip: 'The tools the agent SDK ships',
          keeps: source('builtin'),
        },
        {
          value: 'custom',
          label: 'Custom',
          tip: 'The hub’s own tools, served by the hub',
          keeps: source('custom'),
        },
      ]}
    />
  );
};

/** Groups items under the first of their roles by name, then those with none. */
const byFirstRole = <Item extends Rule | Runbook>(
  items: ReadonlyArray<Item>,
  roles: ReadonlyArray<Role>,
): Array<{ key: string; label: string; items: Array<Item> }> => {
  const ordered = sortRoles(roles);
  const placed = new Set<number>();
  const groups = ordered.map((role) => {
    const mine = byName(
      items.filter((item) => !placed.has(item.id) && item.roleIds.includes(role.id)),
    );
    for (const item of mine) {
      placed.add(item.id);
    }
    return { key: String(role.id), label: role.name, items: mine };
  });
  const rest = byName(items.filter((item) => !placed.has(item.id)));
  return [...groups, { key: 'none', label: 'No role', items: rest }].filter(
    (group) => group.items.length > 0,
  );
};

export const BulkItems = ({
  kind,
  items,
  have,
  agents,
  staged,
  dispatch,
  preview,
}: BulkContext & {
  readonly kind: 'rule' | 'runbook';
  readonly items: ReadonlyArray<Rule | Runbook>;
  /** How many of the selection get each item today, by role or by hand, as the server says. */
  readonly have: ReadonlyMap<number, number>;
  /** The server's account of what the staged changes do to each agent's prompt. */
  readonly preview: BulkPreview | undefined;
}): ReactElement => {
  const { roles } = useRoleOptions();
  const field = kind === 'rule' ? 'rules' : 'runbooks';
  const entry = entriesFor(dispatch, field);
  const data: Array<BulkGroupData> = byFirstRole(items, roles).map((group) => ({
    key: group.key,
    label: group.label,
    source: group.key === 'none' ? 'no role' : 'role',
    entries: group.items.map((item) =>
      entry(
        {
          id: item.id,
          name: item.name,
          tag: 'trigger' in item ? item.trigger.by : 'header',
          tagTip:
            'trigger' in item
              ? triggerTips[item.trigger.by]
              : 'Its header is in the prompt; the steps load when read',
          scope: 'trigger' in item ? ruleScope(item) : item.description,
          prose: !('trigger' in item),
          details: item.description,
          preview: item.content,
          have: have.get(item.id) ?? 0,
        },
        staged[field],
        item.id,
      ),
    ),
  }));
  const tokens =
    changeCount(staged, field) + changeCount(staged, 'roles') > 0 ? tokenNote(preview) : null;
  return (
    <BulkList
      noun={field}
      nameLabel={kind === 'rule' ? 'Rule' : 'Runbook'}
      tagLabel={kind === 'rule' ? 'Trigger' : 'Loads'}
      scopeLabel={kind === 'rule' ? 'When it loads' : 'What it is for'}
      groups={data}
      total={agents.length}
      summary={summaryOf({
        agents,
        staged,
        field,
        noun: kind,
        tail: `role-linked ${field} follow each agent’s roles${tokens === null ? '' : ` · if saved: ${tokens}`}`,
      })}
      empty={{
        title: `No ${field} yet`,
        description: `Leave bulk edit and open the ${field === 'rules' ? 'Rules' : 'Runbooks'} section to make one.`,
      }}
    />
  );
};

export const BulkProjects = ({
  agents,
  staged,
  dispatch,
  projects,
}: BulkContext & { readonly projects: ReadonlyArray<Project> }): ReactElement => {
  const stage = entriesFor(dispatch, 'projects');
  const data: Array<BulkGroupData> = [
    {
      key: 'all',
      label: 'Projects',
      source: 'link an agent to launch it there',
      entries: byName(projects).map((project) => {
        const count = agents.filter((agent) => agent.projectIds.includes(project.id)).length;
        const entry = stage(
          {
            id: project.id,
            name: project.name,
            tag: project.status === 'ready' ? '' : project.status,
            scope: projectPlace(project),
            prose: false,
            details:
              project.status === 'failed'
                ? `The clone failed: ${project.failure ?? 'no reason given'}. Agents cannot run in it.`
                : 'The agent may only run inside linked projects.',
            preview: '',
            have: count,
          },
          staged.projects,
          project.id,
        );
        return {
          ...entry,
          // a project not ready cannot be launched in, so the cycle skips adding it
          onChange: (change: ItemChange): void =>
            entry.onChange(
              change === 'add' && project.status !== 'ready'
                ? nextItemChange('add', count, agents.length)
                : change,
            ),
        };
      }),
    },
  ];
  return (
    <BulkList
      noun="projects"
      nameLabel="Project"
      scopeLabel="Where it lives"
      groups={data}
      total={agents.length}
      summary={summaryOf({ agents, staged, field: 'projects', noun: 'project' })}
      empty={{
        title: 'No projects yet',
        description:
          'An agent can only run inside a project it is linked to, and none exists yet. Projects are not created from the Library.',
      }}
    />
  );
};
