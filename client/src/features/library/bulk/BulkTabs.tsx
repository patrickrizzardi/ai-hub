import type { ReactElement, ReactNode } from 'react';
import { Fragment, useState } from 'react';

import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { DenseHeaderRow, DenseList } from '@/components/ui/DenseRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { MixedValue } from '@/components/ui/MixedValue';
import { NoteTag } from '@/components/ui/NoteTag';
import { RoleChip } from '@/components/ui/RoleChip';
import { TokenSummary } from '@/components/ui/TokenSummary';
import type { ToolGroup } from '@shared/validation/ToolCatalog';
import { claudeEffort, claudeModel } from '@shared/validation/Claude';

import type { Agent, Project, Role, Rule, Runbook } from '../api/types';
import { bulkColumns } from '../components/ListParts';
import { projectPlace } from '../agent/ProjectsTab';
import { byName, ruleScope, sortRoles } from '../logic/libraryLists';
import type { ItemChange, ListField, Staged, StagedAction } from '../logic/staged';
import { itemChange, nextItemChange, shownCheck } from '../logic/staged';
import { RolePicker } from '../roles/RolePicker';
import { useRoleOptions } from '../roles/useRoleOptions';
import { BulkRow } from './BulkRow';

export interface BulkContext {
  readonly agents: ReadonlyArray<Agent>;
  readonly staged: Staged;
  readonly dispatch: (action: StagedAction) => void;
}

const setItem =
  (dispatch: BulkContext['dispatch'], field: ListField, id: number | string) =>
  (change: ItemChange): void =>
    dispatch({ type: 'setItem', field, id, change });

const BulkHeader = ({
  first,
  scope,
}: {
  readonly first: string;
  readonly scope: string;
}): ReactElement => (
  <DenseHeaderRow columns={bulkColumns}>
    <span />
    <span>{first}</span>
    <span />
    <span>{scope}</span>
    <span className="text-right">Have it</span>
    <span />
  </DenseHeaderRow>
);

const Group = ({
  label,
  source,
  children,
}: {
  readonly label: string;
  readonly source: ReactNode;
  readonly children: ReactNode;
}): ReactElement => {
  const [open, setOpen] = useState(true);
  return (
    <>
      <CollapsibleGroupHeader
        label={label}
        source={source}
        open={open}
        onOpenChange={setOpen}
        leading={<span />}
      />
      {open ? children : null}
    </>
  );
};

/** Model, effort and roles across the selection; the definition stays per agent. */
export const BulkIdentity = ({ agents, staged, dispatch }: BulkContext): ReactElement => {
  const { roles, usage } = useRoleOptions();
  const total = agents.length;
  const shown = sortRoles(
    roles.filter(
      (role) =>
        agents.some((agent) => agent.roleIds.includes(role.id)) ||
        staged.roles.add.includes(role.id),
    ),
  );
  const have = (role: Role): number =>
    agents.filter((agent) => agent.roleIds.includes(role.id)).length;
  return (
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
};

const changeCount = (staged: Staged, field: ListField): number =>
  staged[field].add.length + staged[field].remove.length;

export const BulkTools = ({
  agents,
  staged,
  dispatch,
  groups,
}: BulkContext & { readonly groups: ReadonlyArray<ToolGroup> }): ReactElement => (
  <>
    <TokenSummary>
      Ticks apply to all {agents.length} selected agents · <b>{changeCount(staged, 'tools')}</b>{' '}
      tool changes staged
    </TokenSummary>
    <DenseList label="Tools">
      <BulkHeader first="Tool" scope="What it does" />
      {groups.map((group) => (
        <Group
          key={`${group.source}:${group.category}`}
          label={group.label}
          source={
            group.source === 'custom' ? <span className="text-acc-2">custom</span> : 'built-in'
          }
        >
          {group.tools.map((tool) => (
            <BulkRow
              key={tool.name}
              name={tool.name}
              tag=""
              scope={tool.description}
              prose
              have={agents.filter((agent) => agent.tools.includes(tool.name)).length}
              total={agents.length}
              change={itemChange(staged.tools, tool.name)}
              onChange={setItem(dispatch, 'tools', tool.name)}
            />
          ))}
        </Group>
      ))}
    </DenseList>
  </>
);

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
}: BulkContext & {
  readonly kind: 'rule' | 'runbook';
  readonly items: ReadonlyArray<Rule | Runbook>;
  /** How many of the selection get each item today, by role or by hand, as the server says. */
  readonly have: ReadonlyMap<number, number>;
}): ReactElement => {
  const { roles } = useRoleOptions();
  const field = kind === 'rule' ? 'rules' : 'runbooks';
  if (items.length === 0) {
    return (
      <EmptyState
        className="h-full"
        title={`No ${field} yet`}
        description={`Leave bulk edit and open the ${field === 'rules' ? 'Rules' : 'Runbooks'} section to make one.`}
      />
    );
  }
  return (
    <>
      <TokenSummary>
        Ticks apply to all {agents.length} selected agents · <b>{changeCount(staged, field)}</b>{' '}
        {kind} changes staged · role-linked {field} follow each agent’s roles
      </TokenSummary>
      <DenseList label={kind === 'rule' ? 'Rules' : 'Runbooks'}>
        <BulkHeader
          first={kind === 'rule' ? 'Rule' : 'Runbook'}
          scope={kind === 'rule' ? 'When it loads' : 'What it is for'}
        />
        {byFirstRole(items, roles).map((group) => (
          <Group
            key={group.key}
            label={group.label}
            source={group.key === 'none' ? 'no role' : 'role'}
          >
            {group.items.map((item) => (
              <Fragment key={item.id}>
                <BulkRow
                  name={item.name}
                  tag={'trigger' in item ? item.trigger.by : 'header'}
                  scope={'trigger' in item ? ruleScope(item) : item.description}
                  prose={!('trigger' in item)}
                  have={have.get(item.id) ?? 0}
                  total={agents.length}
                  change={itemChange(staged[field], item.id)}
                  onChange={setItem(dispatch, field, item.id)}
                />
              </Fragment>
            ))}
          </Group>
        ))}
      </DenseList>
    </>
  );
};

export const BulkProjects = ({
  agents,
  staged,
  dispatch,
  projects,
}: BulkContext & { readonly projects: ReadonlyArray<Project> }): ReactElement =>
  projects.length === 0 ? (
    <EmptyState
      className="h-full"
      title="No projects yet"
      description="An agent can only run inside a project it is linked to, and none exists yet. Projects are not created from the Library."
    />
  ) : (
    <>
      <TokenSummary>
        Ticks apply to all {agents.length} selected agents ·{' '}
        <b>{changeCount(staged, 'projects')}</b> project changes staged
      </TokenSummary>
      <DenseList label="Projects">
        <BulkHeader first="Project" scope="Where it lives" />
        {byName(projects).map((project) => {
          const have = agents.filter((agent) => agent.projectIds.includes(project.id)).length;
          return (
            <BulkRow
              key={project.id}
              name={project.name}
              tag={project.status === 'ready' ? '' : project.status}
              scope={projectPlace(project)}
              have={have}
              total={agents.length}
              change={itemChange(staged.projects, project.id)}
              onChange={(change) =>
                // a project not ready cannot be launched in, so the cycle skips adding it
                setItem(
                  dispatch,
                  'projects',
                  project.id,
                )(
                  change === 'add' && project.status !== 'ready'
                    ? nextItemChange('add', have, agents.length)
                    : change,
                )
              }
            />
          );
        })}
      </DenseList>
    </>
  );
