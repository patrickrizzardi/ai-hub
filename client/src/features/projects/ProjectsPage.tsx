import type { ReactElement } from 'react';
import { useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { useRunning } from '@/features/org/running/useRunning';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';

import { DeleteDialog } from '../library/components/DeleteDialog';
import { useAgents, useBulkSave, useDeleteProject, useProjects } from '../library/api/queries';
import type { Project } from '../library/api/types';
import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { NewProjectDialog } from './NewProjectDialog';
import type { ProjectActivity } from './projectActivity';
import { activityByProject, quietProject } from './projectActivity';
import { ProjectHeader } from './ProjectHeader';
import type { RailControls } from './ProjectRail';
import { initialRail, ProjectRail, railRows } from './ProjectRail';
import type { ProjectCentreApi } from './ProjectCentre';
import { ProjectCentre } from './ProjectCentre';
import type { RightTab } from './ProjectRight';
import { ProjectRight } from './ProjectRight';

/** On a phone one part shows under the header: the org flow, or one of the right column's lists. */
type PhoneView = 'org' | RightTab;

const phoneViews: ReadonlyArray<{ value: PhoneView; label: string }> = [
  { value: 'org', label: 'Org' },
  { value: 'board', label: 'Board' },
  { value: 'library', label: 'Library' },
];

/** Agents a new project was not attached to, and why: the project stays, the attach can be retried. */
interface UnattachedAgents {
  readonly projectId: number;
  readonly agentIds: ReadonlyArray<number>;
  readonly reason: string;
}

const listNames = (names: ReadonlyArray<string>): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** Where a project still cloning, or whose clone failed, keeps its centre: no workspace yet. */
const CloneState = ({
  project,
  onRemove,
}: {
  readonly project: Project;
  readonly onRemove: () => void;
}): ReactElement =>
  project.status === 'cloning' ? (
    <EmptyState
      className="min-h-60 flex-1"
      icon={<Spinner size={18} label="Cloning" />}
      title={`Cloning ${project.githubUrl?.replace(/^https:\/\/github\.com\//, '') ?? project.name}`}
      description="The workspace opens here when the clone finishes. Sessions can start after that."
    />
  ) : (
    <EmptyState
      className="min-h-60 flex-1"
      title="The clone failed"
      description={project.failure ?? 'The hub could not copy the repository.'}
      action={
        <Button variant="secondary" onClick={onRemove}>
          Remove this project
        </Button>
      }
    />
  );

/** The strip under the header while a new project's attach runs, or after the hub refused it. */
const AttachNotice = ({
  project,
  unattached,
  agentName,
  onRetry,
  onDismiss,
}: {
  readonly project: Project;
  /** Null while the attach is still under way. */
  readonly unattached: UnattachedAgents | null;
  readonly agentName: (id: number) => string;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}): ReactElement => (
  <div className="flex-none border-b border-line-solid bg-rail px-4 py-2.5">
    {unattached === null ? (
      <InlineNotice tone="info">Attaching {project.name} to the agents you ticked…</InlineNotice>
    ) : (
      <InlineNotice
        tone="warn"
        actions={
          <>
            <Button variant="warn-outline" size="sm" onClick={onRetry}>
              Try again
            </Button>
            <Button variant="ghost" size="sm" onClick={onDismiss}>
              Dismiss
            </Button>
          </>
        }
      >
        {project.name} was created, but <b>{listNames(unattached.agentIds.map(agentName))}</b>{' '}
        {unattached.agentIds.length === 1 ? 'was' : 'were'} not attached to it: {unattached.reason}
      </InlineNotice>
    )}
  </div>
);

/** The phone's switch under the header: the org flow, the board or the Library. */
const PhoneSwitch = ({
  view,
  onViewChange,
}: {
  readonly view: PhoneView;
  readonly onViewChange: (view: PhoneView) => void;
}): ReactElement => (
  <div
    role="group"
    aria-label="Show"
    className="sticky top-0 z-[6] hidden flex-none border-b border-line bg-rail px-2 max-[760px]:flex"
  >
    {phoneViews.map((option) => (
      <button
        key={option.value}
        type="button"
        aria-pressed={view === option.value}
        onClick={() => onViewChange(option.value)}
        className={cx(
          '-mb-px flex flex-1 items-center justify-center border-0 border-b-2 border-transparent bg-transparent px-2.5 pt-3 pb-[11px] text-ui leading-none font-medium text-dim hover:bg-surface-2 hover:text-fg',
          'aria-pressed:border-acc aria-pressed:bg-hover aria-pressed:text-fg',
        )}
      >
        {option.label}
      </button>
    ))}
  </div>
);

/** What fills the page beside the rail when no project is open: loading, none yet, or a bad address. */
const NoProject = ({
  projects,
  onNew,
}: {
  readonly projects: ReadonlyArray<Project> | undefined;
  readonly onNew: () => void;
}): ReactElement => {
  if (projects === undefined) {
    return (
      <Panel aria-label="Project" className="col-span-2 max-[1040px]:col-span-1">
        <Spinner className="m-auto" label="Loading the projects" />
      </Panel>
    );
  }
  const none = projects.length === 0;
  return (
    <Panel aria-label="Project" className="col-span-2 max-[1040px]:col-span-1">
      <EmptyState
        className="flex-1"
        title={none ? 'No projects yet' : 'No such project'}
        description={
          none
            ? 'A project is the workspace its agents work in. Create one to start.'
            : 'Nothing lives at this address. Pick a project on the left.'
        }
        {...(none ? { action: <Button onClick={onNew}>New project</Button> } : {})}
      />
    </Panel>
  );
};

/**
 * The open project: the centre column (header, the attach notice, the phone's switch, then the org
 * flow, or the clone's state while there is no workspace) and the right column.
 */
const ProjectColumns = ({
  project,
  activity,
  fresh,
  notice,
  onRemove,
}: {
  readonly project: Project;
  readonly activity: ProjectActivity;
  readonly fresh: boolean;
  readonly notice: ReactElement | null;
  readonly onRemove: () => void;
}): ReactElement => {
  const [phoneView, setPhoneView] = useState<PhoneView>('org');
  const [rightTab, setRightTab] = useState<RightTab>('board');
  const centre = useRef<ProjectCentreApi>(null);
  return (
    <>
      <Panel aria-label={project.name} className="max-[1040px]:overflow-visible">
        <ProjectHeader
          project={project}
          activity={activity}
          fresh={fresh}
          onTalkToLead={() => {
            setPhoneView('org');
            centre.current?.talkToLead();
          }}
        />
        {notice}
        <PhoneSwitch
          view={phoneView}
          onViewChange={(view) => {
            setPhoneView(view);
            if (view !== 'org') {
              setRightTab(view);
            }
          }}
        />
        <div
          className={cx(
            'flex min-h-0 flex-1 flex-col',
            phoneView !== 'org' && 'max-[760px]:hidden',
          )}
        >
          {project.status === 'ready' ? (
            <ProjectCentre key={project.id} ref={centre} project={project} />
          ) : (
            <CloneState project={project} onRemove={onRemove} />
          )}
        </div>
      </Panel>
      <Panel
        tone="rail"
        aria-label={`${project.name}: board and Library`}
        className={cx(
          'max-[1040px]:h-[640px] max-[760px]:h-auto max-[760px]:min-h-[480px]',
          phoneView === 'org' && 'max-[760px]:hidden',
        )}
      >
        <ProjectRight
          project={project}
          tab={rightTab}
          onTabChange={(tab) => {
            setRightTab(tab);
            if (phoneView !== 'org') {
              setPhoneView(tab);
            }
          }}
        />
      </Panel>
    </>
  );
};

/**
 * Attaching a new project to the agents ticked for it: one PUT /agents/bulk adding its id to their
 * projects. A refusal is kept, with the agents and the hub's reason, until it is retried or
 * dismissed; the project itself is never touched by it.
 */
const useAttachNewProject = (): {
  readonly send: (projectId: number, agentIds: ReadonlyArray<number>) => void;
  /** The strip a project shows under its header: while its attach runs, or after it was refused. */
  readonly noticeFor: (project: Project) => ReactElement | null;
} => {
  const attach = useBulkSave();
  const agents = useAgents();
  const [unattached, setUnattached] = useState<UnattachedAgents | null>(null);
  const agentName = (id: number): string =>
    agents.data?.find((agent) => agent.id === id)?.name ?? `agent ${id}`;
  const send = (projectId: number, agentIds: ReadonlyArray<number>): void => {
    setUnattached(null);
    attach.mutate(
      { agentIds: [...agentIds], changes: { projects: { add: [projectId], remove: [] } } },
      { onError: (error) => setUnattached({ projectId, agentIds, reason: error.message }) },
    );
  };
  const noticeFor = (project: Project): ReactElement | null => {
    const refused = unattached?.projectId === project.id ? unattached : null;
    const running =
      attach.isPending && attach.variables.changes.projects?.add.includes(project.id) === true;
    return refused === null && !running ? null : (
      <AttachNotice
        project={project}
        unattached={refused}
        agentName={agentName}
        onRetry={() => {
          if (refused !== null) {
            send(refused.projectId, refused.agentIds);
          }
        }}
        onDismiss={() => setUnattached(null)}
      />
    );
  };
  return { send, noticeFor };
};

/** The confirm before a project is deleted, with the hub's refusal in its foot. */
const RemoveProjectDialog = ({
  project,
  onClose,
  onDeleted,
}: {
  /** The project to delete; null keeps the dialog closed. */
  readonly project: Project | null;
  readonly onClose: () => void;
  readonly onDeleted: (id: number) => void;
}): ReactElement => {
  const remove = useDeleteProject(onDeleted);
  return (
    <DeleteDialog
      open={project !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
          remove.reset();
        }
      }}
      title={`Remove ${project?.name ?? 'this project'}?`}
      description="The project and whatever its clone left in the workspace are deleted, and every agent attached to it loses it. This cannot be undone."
      pending={remove.isPending}
      error={remove.error?.message ?? null}
      onConfirm={() => {
        if (project !== null) {
          remove.mutate(project.id);
        }
      }}
    />
  );
};

/**
 * The Projects page: every project down the left, and the one in the address (/projects/:projectId)
 * filling the rest: its header, the org flow in the centre and its board and Library on the right.
 * /projects alone opens the first project in the rail's order. New project creates one (and
 * attaches it to the agents ticked); a GitHub project shows 'cloning' until its finished row is
 * pushed, then 'ready', or 'failed' with a Remove.
 */
export const ProjectsPage = (): ReactElement => {
  useLibrarySocket();
  const { projectId: routeId } = useParams<'projectId'>();
  const navigate = useNavigate();
  const projects = useProjects();
  const running = useRunning();
  const attach = useAttachNewProject();
  const [controls, setControls] = useState<RailControls>(initialRail);
  const [creating, setCreating] = useState(false);
  // projects created on this visit: once cloned and before anything runs they read Ready
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const [removing, setRemoving] = useState<Project | null>(null);

  const activity = useMemo(() => activityByProject(running.sessions), [running.sessions]);
  const activityOf = (id: number): ProjectActivity => activity.get(id) ?? quietProject;

  const list = projects.data;
  const selectedId = routeId === undefined ? null : Number(routeId);
  const selected = list?.find((project) => project.id === selectedId) ?? null;

  const [first] =
    routeId === undefined && list !== undefined ? railRows(list, activityOf, initialRail) : [];
  if (first !== undefined) {
    return <Navigate to={`/projects/${first.id}`} replace />;
  }

  const onCreated = (project: Project, agentIds: ReadonlyArray<number>): void => {
    setFresh(new Set([...fresh, project.id]));
    // the new row must show whatever the filter was
    setControls({ ...controls, search: '', chip: 'all' });
    inBackground(Promise.resolve(navigate(`/projects/${project.id}`)));
    if (agentIds.length > 0) {
      attach.send(project.id, agentIds);
    }
  };
  const onDeleted = (id: number): void => {
    setRemoving(null);
    if (id === selectedId) {
      inBackground(Promise.resolve(navigate('/projects', { replace: true })));
    }
  };
  const loadFailure =
    projects.isError && list === undefined
      ? {
          message: projects.error.message,
          retry: (): void => inBackground(projects.refetch()),
        }
      : null;

  return (
    <>
      <Regions
        columns="248px minmax(0,1fr) 520px"
        className="max-[1360px]:grid-cols-[232px_minmax(0,1fr)_460px] max-[1040px]:h-auto max-[1040px]:grid-cols-1"
      >
        <ProjectRail
          projects={list ?? null}
          failure={loadFailure}
          activity={activityOf}
          selectedId={selectedId}
          fresh={fresh}
          controls={controls}
          onControlsChange={setControls}
          onNew={() => setCreating(true)}
          onRemove={setRemoving}
        />
        {selected === null ? (
          <NoProject projects={list} onNew={() => setCreating(true)} />
        ) : (
          <ProjectColumns
            project={selected}
            activity={activityOf(selected.id)}
            fresh={fresh.has(selected.id)}
            onRemove={() => setRemoving(selected)}
            notice={attach.noticeFor(selected)}
          />
        )}
      </Regions>
      <NewProjectDialog open={creating} onOpenChange={setCreating} onCreated={onCreated} />
      <RemoveProjectDialog
        project={removing}
        onClose={() => setRemoving(null)}
        onDeleted={onDeleted}
      />
    </>
  );
};
