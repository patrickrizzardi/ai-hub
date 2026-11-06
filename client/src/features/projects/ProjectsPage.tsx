import type { ReactElement, RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { useRunning } from '@/features/org/running/useRunning';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import { ProjectEditor } from '../editor/ProjectEditor';
import { useEditorWorktrees } from '../editor/useEditorWorktrees';
import { DeleteDialog } from '../library/components/DeleteDialog';
import {
  useAgents,
  useDeleteProject,
  useProjectItemCounts,
  useProjects,
} from '../library/api/queries';
import type { Project } from '../library/api/types';
import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { useBoard } from '../board/api/queries';
import { buildTree, liveCount } from '../plan/logic/tree';
import { PlanTab } from '../plan/PlanTab';
import { useAccounts, useSecrets } from '../secrets/api/queries';
import { credentialsCount } from '../secrets/logic/summary';
import { useProjectPicks } from '../toolchains/api/queries';
import { ProjectToolchains } from '../toolchains/components/ProjectToolchains';
import { useProjectAttach } from './createProject';
import { NewProjectDialog } from './NewProjectDialog';
import type { ProjectActivity } from './projectActivity';
import { activityByProject, quietProject } from './projectActivity';
import { ProjectHeader } from './ProjectHeader';
import type { RailControls } from './ProjectRail';
import { initialRail, ProjectRail, railRows, shortPlace } from './ProjectRail';
import type { ProjectCentreApi } from './ProjectCentre';
import { CentreNote, ProjectCentre } from './ProjectCentre';
import { ProjectCredentials } from './ProjectCredentials';
import { ProjectGit } from './ProjectGit';
import { libraryCount, ProjectLibrary, useProjectLibrary } from './ProjectLibrary';
import { ProjectRight } from './ProjectRight';

/**
 * A project's sections, the tabs along its header's foot: Overview at the project's own address,
 * Plan, Library, Credentials, Toolchains, Git and Editor at /projects/:id/plan, /library,
 * /credentials, /toolchains, /git and /editor.
 */
export type ProjectSection =
  | 'overview'
  | 'plan'
  | 'library'
  | 'credentials'
  | 'toolchains'
  | 'git'
  | 'editor';

const sectionWords: ReadonlyArray<ProjectSection> = [
  'plan',
  'library',
  'credentials',
  'toolchains',
  'git',
  'editor',
];

/** The section an address names; null for a word that is not one. */
const sectionOf = (word: string | undefined): ProjectSection | null => {
  if (word === undefined) {
    return 'overview';
  }
  return sectionWords.find((section) => section === word) ?? null;
};

/** Where a project's section lives. */
export const sectionPath = (projectId: number, section: ProjectSection): string =>
  section === 'overview' ? `/projects/${projectId}` : `/projects/${projectId}/${section}`;

/** On a phone the Overview shows one part under the header: the org flow, or the board. */
type PhoneView = 'org' | 'board';

const phoneViews: ReadonlyArray<{ value: PhoneView; label: string }> = [
  { value: 'org', label: 'Org' },
  { value: 'board', label: 'Board' },
];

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
    <CentreNote
      mark={<Spinner size={12} label="Cloning" />}
      title={`Cloning ${shortPlace(project)}`}
      description="The workspace opens here when the clone finishes. Sessions can start after that."
    />
  ) : (
    <CentreNote
      title="The clone failed"
      description={`${project.failure ?? 'The hub could not copy the repository.'} To try again, remove this project and create it again with the corrected address.`}
      action={
        <Button variant="secondary" onClick={onRemove}>
          Remove this project
        </Button>
      }
    />
  );

/**
 * The strip under the header while a new project's attach runs, or after the hub refused it: the
 * project stays, the agents left out are named, and Try again sends only the attach. Each project
 * keeps its own (`useProjectAttach`), so it shows whenever that project is selected.
 */
const AttachStrip = ({ project }: { readonly project: Project }): ReactElement | null => {
  const { outcome, retry, dismiss } = useProjectAttach(project.id);
  const agents = useAgents();
  if (outcome === null) {
    return null;
  }
  const agentName = (id: number): string =>
    agents.data?.find((agent) => agent.id === id)?.name ?? `agent ${id}`;
  return (
    <div className="flex-none border-b border-line-solid bg-rail px-4 py-2.5">
      {outcome.state === 'attaching' ? (
        <InlineNotice tone="info">Attaching {project.name} to the agents you ticked…</InlineNotice>
      ) : (
        <InlineNotice
          tone="warn"
          actions={
            <>
              <Button variant="warn-outline" size="sm" onClick={retry}>
                Try again
              </Button>
              <Button variant="ghost" size="sm" onClick={dismiss}>
                Dismiss
              </Button>
            </>
          }
        >
          {project.name} was created, but <b>{listNames(outcome.agentIds.map(agentName))}</b>{' '}
          {outcome.agentIds.length === 1 ? 'was' : 'were'} not attached to it: {outcome.reason}
        </InlineNotice>
      )}
    </div>
  );
};

/** The phone's switch inside Overview: the org flow or the board. */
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
      <Panel aria-label="Project">
        <Spinner className="m-auto" label="Loading the projects" />
      </Panel>
    );
  }
  const none = projects.length === 0;
  return (
    <Panel aria-label="Project">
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

const trigger = 'px-3 pt-3 pb-[11px]';

/**
 * The section tabs along the header's foot, each with its count; the Editor's, in amber, is the
 * files the editor's worktree holds uncommitted, flagged until they are committed or discarded.
 */
const SectionTabs = ({
  project,
  uncommitted,
  overviewTab,
}: {
  readonly project: Project;
  readonly uncommitted: number | null;
  readonly overviewTab: RefObject<HTMLButtonElement | null>;
}): ReactElement => {
  const library = libraryCount(useProjectLibrary(project.id));
  const picked = useProjectPicks(project.id).data?.picks.length ?? 0;
  const board = useBoard({ kind: 'project', projectId: project.id });
  const live = board.data === undefined ? 0 : liveCount(buildTree(board.data));
  const secrets = useSecrets();
  const accounts = useAccounts();
  const credentials =
    secrets.data === undefined || accounts.data === undefined
      ? null
      : credentialsCount(project, secrets.data, accounts.data);
  return (
    <TabsList aria-label={`${project.name} sections`} className="gap-0.5 border-b-0 px-2.5">
      <TabsTrigger ref={overviewTab} value="overview" className={trigger}>
        Overview
      </TabsTrigger>
      <TabsTrigger
        value="plan"
        className={trigger}
        {...(live === 0 ? {} : { count: `${live} live`, staged: true })}
      >
        Plan
      </TabsTrigger>
      <TabsTrigger
        value="library"
        className={trigger}
        {...(library === undefined ? {} : { count: library })}
      >
        Library
      </TabsTrigger>
      <TabsTrigger
        value="credentials"
        className={trigger}
        {...(credentials === null ? {} : { count: credentials.text, warn: credentials.warn })}
      >
        Credentials
      </TabsTrigger>
      <TabsTrigger
        value="toolchains"
        className={trigger}
        {...(picked === 0 ? {} : { count: picked })}
      >
        Toolchains
      </TabsTrigger>
      <TabsTrigger value="git" className={trigger}>
        Git
      </TabsTrigger>
      <TabsTrigger
        value="editor"
        className={trigger}
        {...(uncommitted === null || uncommitted === 0 ? {} : { count: uncommitted, warn: true })}
      >
        Editor
      </TabsTrigger>
    </TabsList>
  );
};

// a section kept mounted while another shows, so a switch keeps the org flow, the chat and the
// Library's filters where they were
const kept = 'min-h-0 flex-1 data-[state=inactive]:hidden';

/**
 * The open project, one region beside the rail: the header across it with the section tabs, the
 * attach strip, then the section. Overview is the org flow (or the clone's state while there is no
 * workspace) beside the board; Plan the project's plans as a tree beside the picked item; Library is the project's own rules and runbooks; Credentials what
 * it runs on and what its sessions are given; Toolchains the languages its agents can use; Git
 * which of its agents' git actions wait for the owner, and the worktrees the hub kept for them;
 * Editor is VS Code on one of its worktrees, kept mounted once opened so a switch away and back
 * finds it as it was.
 */
const ProjectWorkspace = ({
  project,
  section,
  activity,
  fresh,
  editorPick,
  onEditorPick,
  onRemove,
}: {
  readonly project: Project;
  readonly section: ProjectSection;
  readonly activity: ProjectActivity;
  readonly fresh: boolean;
  /** The worktree picked in the Editor on this visit; undefined opens the first. */
  readonly editorPick: number | undefined;
  readonly onEditorPick: (worktreeId: number) => void;
  readonly onRemove: () => void;
}): ReactElement => {
  const navigate = useNavigate();
  const [phoneView, setPhoneView] = useState<PhoneView>('org');
  // Talk to lead pressed on another section: the chat opens once the Overview shows
  const [leadWanted, setLeadWanted] = useState(false);
  // the project whose Editor has been shown on this visit: its frame stays mounted from then on
  const [editorSeen, setEditorSeen] = useState<number | null>(null);
  const centre = useRef<ProjectCentreApi>(null);
  const overviewTab = useRef<HTMLButtonElement>(null);
  const library = useProjectLibrary(project.id);
  const editing = section === 'editor';
  const worktrees = useEditorWorktrees(project.id, editorPick, editing);
  useEffect(() => {
    if (editing) {
      setEditorSeen(project.id);
    }
  }, [editing, project.id]);
  useEffect(() => {
    if (leadWanted && section === 'overview') {
      setLeadWanted(false);
      centre.current?.talkToLead();
    }
  }, [leadWanted, section]);
  const go = (next: ProjectSection): void =>
    inBackground(Promise.resolve(navigate(sectionPath(project.id, next))));
  return (
    <Panel aria-label={project.name} className="max-[1040px]:overflow-visible">
      <Tabs
        value={section}
        onValueChange={(value) => go(sectionOf(value) ?? 'overview')}
        className="flex min-h-0 flex-1 flex-col"
      >
        <ProjectHeader
          project={project}
          activity={activity}
          fresh={fresh}
          sections={
            <SectionTabs
              project={project}
              uncommitted={worktrees.uncommitted}
              overviewTab={overviewTab}
            />
          }
          onOpenEditor={editing ? null : () => go('editor')}
          onTalkToLead={() => {
            setPhoneView('org');
            if (section === 'overview') {
              centre.current?.talkToLead();
            } else {
              setLeadWanted(true);
              go('overview');
            }
          }}
        />
        <AttachStrip project={project} />
        <TabsContent value="overview" forceMount className={`flex flex-col ${kept}`}>
          <PhoneSwitch view={phoneView} onViewChange={setPhoneView} />
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_460px] gap-px bg-line-solid max-[1040px]:grid-cols-1">
            <div
              className={cx(
                'flex min-h-0 min-w-0 flex-col bg-region',
                phoneView !== 'org' && 'max-[760px]:hidden',
              )}
            >
              {project.status === 'ready' ? (
                <ProjectCentre key={project.id} ref={centre} project={project} />
              ) : (
                <CloneState project={project} onRemove={onRemove} />
              )}
            </div>
            <section
              aria-label={`${project.name} board`}
              className={cx(
                'flex min-h-0 min-w-0 flex-col bg-rail max-[1040px]:h-[640px] max-[760px]:h-auto max-[760px]:min-h-[480px]',
                phoneView === 'org' && 'max-[760px]:hidden',
              )}
            >
              <ProjectRight project={project} />
            </section>
          </div>
        </TabsContent>
        <TabsContent value="plan" className="flex min-h-0 flex-1 flex-col bg-region">
          <PlanTab project={project} key={project.id} />
        </TabsContent>
        <TabsContent value="library" forceMount className={`flex flex-col bg-rail ${kept}`}>
          <div className="mx-auto flex min-h-0 w-full max-w-[900px] flex-1 flex-col py-2 max-[1040px]:min-h-[480px]">
            <ProjectLibrary project={project} state={library} key={project.id} />
          </div>
        </TabsContent>
        <TabsContent value="credentials" className="flex min-h-0 flex-1 flex-col">
          <ProjectCredentials project={project} />
        </TabsContent>
        <TabsContent value="toolchains" className="flex min-h-0 flex-1 flex-col">
          <ProjectToolchains projectId={project.id} projectName={project.name} />
        </TabsContent>
        <TabsContent value="git" className="flex min-h-0 flex-1 flex-col">
          <ProjectGit project={project} />
        </TabsContent>
        <TabsContent
          value="editor"
          {...(editing || editorSeen === project.id ? { forceMount: true } : {})}
          className={`flex flex-col bg-region ${kept} max-[1040px]:h-[max(600px,100dvh)] max-[1040px]:flex-none`}
        >
          <ProjectEditor
            key={project.id}
            project={project}
            worktrees={worktrees}
            visible={editing}
            onPick={onEditorPick}
            onLeave={() => {
              go('overview');
              requestAnimationFrame(() => overviewTab.current?.focus());
            }}
          />
        </TabsContent>
      </Tabs>
    </Panel>
  );
};

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/**
 * What the delete takes with it from the Library, as a sentence: "Its 2 rules and 1 runbook are
 * deleted with it." Nothing when it has none; while the count is on its way, or could not be read,
 * a sentence that says so without a number.
 */
const goesWith = (counts: { rules: number; runbooks: number } | undefined): string => {
  if (counts === undefined) {
    return ' Any rules and runbooks that belong to it are deleted with it.';
  }
  const parts = [
    ...(counts.rules > 0 ? [counted(counts.rules, 'rule')] : []),
    ...(counts.runbooks > 0 ? [counted(counts.runbooks, 'runbook')] : []),
  ];
  if (parts.length === 0) {
    return '';
  }
  const total = counts.rules + counts.runbooks;
  return ` Its ${listNames(parts)} ${total === 1 ? 'is' : 'are'} deleted with it.`;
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
  const counts = useProjectItemCounts(project?.id ?? null);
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
      description={`The project and whatever its clone left in the workspace are deleted, and every agent attached to it loses it.${goesWith(counts)} This cannot be undone.`}
      pending={remove.isPending}
      error={remove.error === null ? null : describeFailure(remove.error).message}
      onConfirm={() => {
        if (project !== null) {
          remove.mutate(project.id);
        }
      }}
    />
  );
};

/**
 * The Projects page: every project down the left, and the one in the address (/projects/:projectId,
 * or /projects/:projectId/library, /credentials, /toolchains, /git and /editor for its other sections) filling the rest: its
 * header with the section tabs, then the section. /projects alone opens the first project in the
 * rail's order, and a section word that is not one opens the project's Overview. New project creates one and selects
 * it (its attach to the agents ticked runs on its own, `createProject.ts`); a GitHub project shows
 * 'cloning' until its finished row is pushed, then 'ready', or 'failed' with a Remove.
 */
export const ProjectsPage = (): ReactElement => {
  useLibrarySocket();
  const { projectId: routeId, section: sectionWord } = useParams<'projectId' | 'section'>();
  const navigate = useNavigate();
  const projects = useProjects();
  const running = useRunning();
  const [controls, setControls] = useState<RailControls>(initialRail);
  const [creating, setCreating] = useState(false);
  // projects created on this visit: once cloned and before anything runs they read Ready
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const [removing, setRemoving] = useState<Project | null>(null);
  // the worktree picked in each project's Editor on this visit
  const [editorPicks, setEditorPicks] = useState<ReadonlyMap<number, number>>(new Map());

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
  const section = sectionOf(sectionWord);
  if (section === null && selectedId !== null) {
    return <Navigate to={`/projects/${selectedId}`} replace />;
  }

  const onCreated = (project: Project): void => {
    setFresh(new Set([...fresh, project.id]));
    // the new row must show whatever the filter was
    setControls({ ...controls, search: '', chip: 'all' });
    inBackground(Promise.resolve(navigate(`/projects/${project.id}`)));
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
        columns="248px minmax(0,1fr)"
        className="max-[1360px]:grid-cols-[232px_minmax(0,1fr)] max-[1040px]:h-auto max-[1040px]:grid-cols-1"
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
          // switching project keeps the section in view
          hrefOf={(id) => sectionPath(id, section ?? 'overview')}
        />
        {selected === null ? (
          <NoProject projects={list} onNew={() => setCreating(true)} />
        ) : (
          <ProjectWorkspace
            project={selected}
            section={section ?? 'overview'}
            activity={activityOf(selected.id)}
            fresh={fresh.has(selected.id)}
            editorPick={editorPicks.get(selected.id)}
            onEditorPick={(worktreeId) =>
              setEditorPicks(new Map([...editorPicks, [selected.id, worktreeId]]))
            }
            onRemove={() => setRemoving(selected)}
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
