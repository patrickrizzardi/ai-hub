import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import { Checkbox } from '@/components/ui/Checkbox';
import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { NoteTag } from '@/components/ui/NoteTag';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { useAgents } from '../library/api/queries';
import { useOrg } from '../org/api/queries';
import type { AttachAgent, AttachGroup, AttachSections } from './attachGroups';
import { attachSections, attachSummary } from './attachGroups';

const rowText = 'px-2 py-[7px] text-ui';

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

const Model = ({ agent }: { readonly agent: AttachAgent }): ReactElement => (
  <span className="font-mono text-meta leading-none text-faint max-sm:hidden">
    {agent.defaultModel}
  </span>
);

const ROW = 'flex items-center gap-2.5 rounded-chip py-[7px] pr-2 text-ui leading-[15px]';

/** An agent no linked group covers: its box is its own, direct attach. */
const DirectRow = ({
  agent,
  ticked,
  onToggle,
}: {
  readonly agent: AttachAgent;
  readonly ticked: boolean;
  readonly onToggle: (on: boolean) => void;
}): ReactElement => (
  <label className={cx(ROW, 'cursor-pointer pl-[34px] hover:bg-surface-2')}>
    <Checkbox checked={ticked} onCheckedChange={onToggle} />
    <span className="min-w-0 flex-1 truncate">{agent.name}</span>
    <Model agent={agent} />
  </label>
);

/** An agent its linked group covers: a locked tick that says why, with its direct tick kept under it. */
const LockedRow = ({
  agent,
  group,
  alsoDirect,
}: {
  readonly agent: AttachAgent;
  readonly group: AttachGroup;
  readonly alsoDirect: boolean;
}): ReactElement => (
  <div className={cx(ROW, 'pl-[34px] hover:bg-surface-2')}>
    <Tooltip
      side="bottom"
      align="start"
      content={
        <>
          <b className="font-semibold">Via {group.name}.</b> Every agent in {group.name} gets this
          project.
          {alsoDirect
            ? ' It is ticked directly too, so it keeps the project if you unlink the group.'
            : ''}
          <br />
          To remove it, untick {group.name}, or move {agent.name} out of the group in the org chart.
        </>
      }
    >
      <Checkbox locked checked aria-label={`${agent.name}, via ${group.name}`} />
    </Tooltip>
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <span className="truncate">{agent.name}</span>
      <NoteTag tone="neutral">via {group.name}</NoteTag>
      {alsoDirect ? (
        <NoteTag
          tone="outline-strong"
          tip={`Ticked directly too: unlinking ${group.name} keeps it`}
        >
          also direct
        </NoteTag>
      ) : null}
    </span>
    <Model agent={agent} />
  </div>
);

const groupTip = (group: AttachGroup, linked: boolean): string =>
  linked
    ? `Unlink ${group.name}: its agents lose this project, except those ticked directly too.`
    : `Link ${group.name}: its ${plural(group.agents.length, 'agent')}, and any who join later, get this project.`;

const GroupSection = ({
  group,
  linked,
  directAgentIds,
  open,
  onOpenChange,
  onLinkedChange,
  onAgentChange,
}: {
  readonly group: AttachGroup;
  readonly linked: boolean;
  readonly directAgentIds: ReadonlyArray<number>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onLinkedChange: (on: boolean) => void;
  readonly onAgentChange: (agentId: number, on: boolean) => void;
}): ReactElement => {
  const direct = group.agents.filter((agent) => directAgentIds.includes(agent.id));
  const count = group.agents.length === 0 ? 'no agents' : plural(group.agents.length, 'agent');
  let box: boolean | 'indeterminate' = false;
  if (linked) {
    box = true;
  } else if (direct.length > 0) {
    box = 'indeterminate';
  }
  return (
    <>
      <CollapsibleGroupHeader
        dense
        chevronFirst
        label={group.name}
        open={open}
        onOpenChange={onOpenChange}
        checked={box}
        checkedLabel={`Link ${group.name}`}
        checkedTip={groupTip(group, linked)}
        onCheckedChange={onLinkedChange}
        source="group"
        count={linked || direct.length === 0 ? count : `${count} · ${direct.length} ticked`}
        actions={
          linked ? (
            <NoteTag tone="accent" tip={`Agents who join ${group.name} later get this project too`}>
              linked
            </NoteTag>
          ) : undefined
        }
      />
      {open && group.agents.length === 0 ? (
        <div className="py-[7px] pr-2 pl-[34px] text-label leading-[1.45] text-dim">
          No agents in {group.name} yet. Link it and agents who join it later get this project.
        </div>
      ) : null}
      {open
        ? group.agents.map((agent) =>
            linked ? (
              <LockedRow
                key={agent.id}
                agent={agent}
                group={group}
                alsoDirect={directAgentIds.includes(agent.id)}
              />
            ) : (
              <DirectRow
                key={agent.id}
                agent={agent}
                ticked={directAgentIds.includes(agent.id)}
                onToggle={(on) => onAgentChange(agent.id, on)}
              />
            ),
          )
        : null}
    </>
  );
};

interface AgentAttachListProps {
  readonly sections: AttachSections;
  readonly agentIds: ReadonlyArray<number>;
  readonly groupIds: ReadonlyArray<number>;
  readonly onAgentChange: (agentId: number, on: boolean) => void;
  readonly onGroupChange: (groupId: number, on: boolean) => void;
  /** Said in the well under the rows: loading, none yet, or what failed to load. */
  readonly notes: ReadonlyArray<{ readonly tone: 'faint' | 'warn'; readonly text: string }>;
  /** The id of the element that names the well. */
  readonly labelledBy: string;
}

const LOOSE = 'loose';

/**
 * The "Attach to agents" well of the New project dialog: the chart's groups first, each with a box
 * that links the group (every agent in it, and any who join later, gets the project), then the
 * agents in no group. The members of a linked group show a locked tick; an agent ticked directly
 * keeps that tick underneath, so unlinking the group leaves it attached. A group starts folded,
 * unless it has no agents (what to do is written inside), and the agents in no group start open.
 */
export const AgentAttachList = ({
  sections,
  agentIds,
  groupIds,
  onAgentChange,
  onGroupChange,
  notes,
  labelledBy,
}: AgentAttachListProps): ReactElement => {
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () =>
      new Set([
        LOOSE,
        ...sections.groups
          .filter((group) => group.agents.length === 0)
          .map((group) => `g${group.id}`),
      ]),
  );
  const flip = (key: string, on: boolean): void => {
    const next = new Set(open);
    if (on) {
      next.add(key);
    } else {
      next.delete(key);
    }
    setOpen(next);
  };
  return (
    <div
      role="group"
      aria-labelledby={labelledBy}
      className="grid max-h-[330px] content-start overflow-auto rounded-control bg-bg p-[3px] ring-1 ring-line ring-inset"
    >
      {sections.groups.map((group) => (
        <GroupSection
          key={group.id}
          group={group}
          linked={groupIds.includes(group.id)}
          directAgentIds={agentIds}
          open={open.has(`g${group.id}`)}
          onOpenChange={(on) => flip(`g${group.id}`, on)}
          onLinkedChange={(on) => onGroupChange(group.id, on)}
          onAgentChange={onAgentChange}
        />
      ))}
      {sections.loose.length === 0 ? null : (
        <>
          <CollapsibleGroupHeader
            dense
            chevronFirst
            muted
            label="Not in a group"
            open={open.has(LOOSE)}
            onOpenChange={(on) => flip(LOOSE, on)}
            leading={<span className="size-[15px]" />}
            count={plural(sections.loose.length, 'agent')}
          />
          {open.has(LOOSE)
            ? sections.loose.map((agent) => (
                <DirectRow
                  key={agent.id}
                  agent={agent}
                  ticked={agentIds.includes(agent.id)}
                  onToggle={(on) => onAgentChange(agent.id, on)}
                />
              ))
            : null}
        </>
      )}
      {notes.map((note) => (
        <span
          key={note.text}
          className={cx(rowText, note.tone === 'warn' ? 'text-warn' : 'text-faint')}
        >
          {note.text}
        </span>
      ))}
    </div>
  );
};

interface AttachToAgentsProps {
  readonly agentIds: ReadonlyArray<number>;
  readonly groupIds: ReadonlyArray<number>;
  readonly onAgentChange: (agentId: number, on: boolean) => void;
  readonly onGroupChange: (groupId: number, on: boolean) => void;
}

/** What the well says besides rows: loading, none yet, or what failed to load. */
const wellNotes = (
  agents: ReturnType<typeof useAgents>,
  org: ReturnType<typeof useOrg>,
  sections: AttachSections,
): ReadonlyArray<{ readonly tone: 'faint' | 'warn'; readonly text: string }> => [
  ...(agents.isPending || org.isPending
    ? [{ tone: 'faint' as const, text: 'Loading your agents…' }]
    : []),
  ...(agents.data?.length === 0 && sections.groups.length === 0
    ? [{ tone: 'faint' as const, text: 'You have no agents yet.' }]
    : []),
  ...(agents.isError
    ? [{ tone: 'warn' as const, text: `Your agents did not load: ${agents.error.message}` }]
    : []),
  ...(org.isError
    ? [{ tone: 'warn' as const, text: `Your org groups did not load: ${org.error.message}` }]
    : []),
];

/**
 * The "Attach to agents" field of the New project dialog: the list, the line that counts who gets
 * the project, and the hint. The agents and the chart's groups are read here, so the dialog holds
 * only what is ticked.
 */
export const AttachToAgents = ({
  agentIds,
  groupIds,
  onAgentChange,
  onGroupChange,
}: AttachToAgentsProps): ReactElement => {
  const agents = useAgents();
  const org = useOrg();
  const labelId = useId();
  const sections = attachSections(agents.data ?? [], org.data?.groups ?? [], org.data?.seats ?? []);
  const { linkedNames, direct, gets } = attachSummary(sections, agentIds, groupIds);
  return (
    <div className="grid gap-[7px]">
      <span id={labelId} className="text-label font-medium text-dim">
        Attach to agents<span className="ml-1 font-normal text-faint">optional</span>
      </span>
      <AgentAttachList
        sections={sections}
        agentIds={agentIds}
        groupIds={groupIds}
        onAgentChange={onAgentChange}
        onGroupChange={onGroupChange}
        notes={wellNotes(agents, org, sections)}
        labelledBy={labelId}
      />
      <p className="m-0 text-label leading-[1.45] text-dim [&_b]:font-mono [&_b]:font-medium [&_b]:text-fg">
        {gets === 0 && linkedNames.length === 0 ? (
          'No agent attached yet.'
        ) : (
          <>
            {linkedNames.length === 0 ? null : (
              <>
                {linkedNames.map((name, index) => (
                  <span key={name}>
                    {index === 0 ? '' : ', '}
                    <strong className="font-medium text-fg">{name}</strong>
                  </span>
                ))}{' '}
                linked ·{' '}
              </>
            )}
            <b>{direct}</b> ticked directly · <b>{gets}</b>{' '}
            {gets === 1 ? 'agent gets' : 'agents get'} this project
          </>
        )}
      </p>
      <p className="m-0 text-label leading-[1.45] text-dim">
        Attached agents may then be launched in this project. A linked group stays linked: agents
        who join it later get the project too.
      </p>
    </div>
  );
};
