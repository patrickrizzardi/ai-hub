import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Combobox } from '@/components/ui/Combobox';
import { Icon } from '@/components/ui/Icon';
import { Tooltip } from '@/components/ui/Tooltip';
import { describeFailure } from '@/lib/failure';
import type { ComboboxOption } from '@/lib/combobox';

import { projectPlace } from '../../library/agent/ProjectsTab';
import { useAgents, useProjects } from '../../library/api/queries';
import type { Project } from '../../library/api/types';
import { useSetGroupProjects } from '../api/queries';
import type { OrgGroup } from '../api/types';
import { GroupLabel } from '../SideHeader';
import type { GroupMember } from './groupProjectText';
import { unlinkedText, unlinkTip } from './groupProjectText';
import type { SeatInfo } from './Inspector';

const mutedText = 'm-0 py-1.5 text-label leading-[1.45] text-dim';

/** What the last link or unlink said: a result, or the reason it did not go through. */
interface Notice {
  readonly tone: 'ok' | 'warn';
  readonly body: ReactElement;
}

const unavailable = (project: Project): ComboboxOption['unavailable'] => {
  if (project.status === 'ready') {
    return undefined;
  }
  return project.status === 'cloning'
    ? {
        note: 'cloning',
        tip: 'The clone from GitHub is still running. It can be linked once it is ready.',
      }
    : {
        note: 'clone failed',
        tip: `The clone failed: ${project.failure ?? 'no reason given'}. Agents cannot run in it.`,
      };
};

/**
 * The Projects section of a selected group: the projects linked to it, each with Unlink, and a
 * picker that links one at once. A link reaches every agent in the group, those who join later
 * included, so the section says who loses a project before an unlink and who kept it after.
 * The group's row, and every agent whose projects changed, are swapped in by the write's hook.
 */
export const GroupProjects = ({
  group,
  seats,
}: {
  readonly group: OrgGroup;
  readonly seats: ReadonlyMap<number, SeatInfo>;
}): ReactElement => {
  const projects = useProjects();
  const agents = useAgents();
  const write = useSetGroupProjects();
  const [notice, setNotice] = useState<Notice | null>(null);
  const pickerId = useId();
  const all = projects.data ?? [];
  const linked = all.filter((project) => group.projectIds.includes(project.id));
  const members: Array<GroupMember> = [...seats.values()]
    .filter((seat) => seat.groupId === group.id)
    .map((seat) => ({
      id: seat.agentId,
      name: seat.name,
      directProjectIds: agents.data?.find((agent) => agent.id === seat.agentId)?.projectIds ?? [],
    }));

  const link = (project: Project): void => {
    setNotice(null);
    write.mutate(
      { groupIds: [group.id], add: [project.id], remove: [] },
      {
        onError: (error) =>
          setNotice({
            tone: 'warn',
            body: (
              <>
                <b>{project.name}</b> was not linked: {describeFailure(error).message} Pick it again
                to retry.
              </>
            ),
          }),
      },
    );
  };
  const unlink = (project: Project): void => {
    setNotice(null);
    write.mutate(
      { groupIds: [group.id], add: [], remove: [project.id] },
      {
        onSuccess: ({ agents: lost }) =>
          setNotice({
            tone: 'ok',
            body: (
              <>
                Unlinked <b>{project.name}</b>.{' '}
                {unlinkedText(group.name, members, project.id, lost.length)}
              </>
            ),
          }),
        onError: (error) =>
          setNotice({
            tone: 'warn',
            body: (
              <>
                <b>{project.name}</b> was not unlinked: {describeFailure(error).message}
              </>
            ),
          }),
      },
    );
  };

  const options: Array<ComboboxOption> = all
    .filter((project) => !group.projectIds.includes(project.id))
    .map((project) => {
      const blocked = unavailable(project);
      return {
        value: String(project.id),
        label: project.name,
        detail: projectPlace(project),
        ...(blocked === undefined ? {} : { unavailable: blocked }),
      };
    });

  return (
    <div className="border-t border-line">
      <GroupLabel label="Projects" count={group.projectIds.length} />
      {notice?.tone === 'ok' ? (
        <div className="px-3.5 pb-1.5">
          <Banner tone="ok" compact>
            {notice.body}
          </Banner>
        </div>
      ) : null}
      {projects.isError ? (
        <p className={`${mutedText} px-3.5 text-warn`}>
          The projects did not load: {projects.error.message}
        </p>
      ) : null}
      {linked.map((project) => (
        <div
          key={project.id}
          className="flex min-h-11 items-center gap-2 py-1.5 pr-2 pl-3.5 hover:bg-surface-2"
        >
          <div className="grid min-w-0 flex-1 gap-1">
            <span className="truncate text-ui leading-[1.2]">{project.name}</span>
            <span className="truncate font-mono text-meta text-faint">{projectPlace(project)}</span>
          </div>
          <Tooltip
            content={unlinkTip(project.name, group.name, members, project.id)}
            side="bottom"
            align="end"
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Unlink ${project.name}`}
              disabled={write.isPending}
              onClick={() => unlink(project)}
            >
              Unlink
            </Button>
          </Tooltip>
        </div>
      ))}
      {linked.length === 0 && projects.isSuccess ? (
        <p className={`${mutedText} px-3.5 pt-0 pb-1`}>
          No project linked. Link one and every agent in {group.name} may be launched in it.
        </p>
      ) : null}
      {linked.length > 0 && members.length === 0 ? (
        <p className={`${mutedText} px-3.5 pt-0.5 pb-0`}>
          No agent is in {group.name} yet, so this reaches no one. A seat that joins gets it at
          once.
        </p>
      ) : null}
      <div className="grid gap-[7px] px-3.5 pt-1.5 pb-3">
        <label htmlFor={pickerId} className="text-label font-medium text-dim">
          Link a project
        </label>
        <Combobox
          id={pickerId}
          aria-label="Link a project"
          options={options}
          onSelect={(value) => {
            const picked = all.find((project) => String(project.id) === value);
            if (picked !== undefined && !write.isPending) {
              link(picked);
            }
          }}
          chips={<Icon name="search" size={14} className="text-placeholder" />}
          listsPlaces
          placeholder="Search projects…"
          emptyText="Every project is linked already."
          hint="Linked projects are not listed. ↑↓ to move, Enter to link, Esc to close."
        />
        <p className="m-0 text-label leading-[1.45] text-dim">
          Picking a project links it at once.
        </p>
        {notice?.tone === 'warn' ? (
          <Banner tone="warn" role="alert" compact>
            {notice.body}
          </Banner>
        ) : null}
      </div>
    </div>
  );
};
