import type { ReactElement, RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { useOrg } from '@/features/org/api/queries';
import type { Running } from '@/features/org/running/useRunning';
import { useRunning } from '@/features/org/running/useRunning';
import { usePauseAll } from '@/features/pauseAll/api/pauseAll';
import { useProjectLeads } from '@/features/sessions/api/boundedReads';
import { SessionsPage } from '@/features/sessions/SessionsPage';
import { inBackground } from '@/lib/background';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { describeFailure } from '@/lib/failure';

import { useProjectArtifacts } from '../artifacts/api/queries';
import { ProjectArtifacts } from '../artifacts/ProjectArtifacts';
import { useAllPulls } from '../pulls/api/useAllPulls';
import { railPullsOf } from '../pulls/logic/allPullsModel';
import { ALL_PULLS_ROUTE_WORD } from '../pulls/list/PinnedAllPulls';
import { AllPullsPage } from '../pulls/list/AllPullsPage';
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
import { MissingToolchainStrip } from '../toolchains/components/MissingToolchainStrip';
import { ProjectToolchains } from '../toolchains/components/ProjectToolchains';
import { useProjectAttach } from './createProject';
import { NewProjectDialog } from './NewProjectDialog';
import type { ProjectActivity } from './projectActivity';
import { activityByProject, quietProject } from './projectActivity';
import { ProjectHeader } from './ProjectHeader';
import { newestLead } from './leadSession';
import type { RailControls } from './ProjectRail';
import { initialRail, ProjectRail, projectsNeedingYou, railRows, shortPlace } from './ProjectRail';
import { CentreNote } from './CentreNote';
import { ProjectCredentials } from './ProjectCredentials';
import { ProjectGit } from './ProjectGit';
import { libraryCount, ProjectLibrary, useProjectLibrary } from './ProjectLibrary';
import { ProjectOverview } from './ProjectOverview';
import { RAIL_ID, RailToggle } from './RailTab';
import { useEditorRail } from './useEditorRail';
import type { ProjectSection } from './sections';
import { sectionOf, sectionPath, sessionPath } from './sections';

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
  const org = useOrg();
  if (outcome === null) {
    return null;
  }
  const agentName = (id: number): string =>
    agents.data?.find((agent) => agent.id === id)?.name ?? `agent ${id}`;
  const groupName = (id: number): string =>
    org.data?.groups.find((group) => group.id === id)?.name ?? `group ${id}`;
  const left = [...outcome.groupIds.map(groupName), ...outcome.agentIds.map(agentName)];
  return (
    <div className="flex-none border-b border-line-solid bg-rail px-4 py-2.5">
      {outcome.state === 'attaching' ? (
        <InlineNotice tone="info">Attaching {project.name} to what you ticked…</InlineNotice>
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
          {project.name} was created, but <b>{listNames(left)}</b>{' '}
          {left.length === 1 ? 'was' : 'were'} not attached to it: {outcome.reason}
        </InlineNotice>
      )}
    </div>
  );
};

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

const fullTrigger = 'px-3 pt-3 pb-[11px]';
// on the Editor's one 40px row
const compactTrigger = 'h-10 px-3';

/**
 * The section tabs along the header's foot, each with its count; the Sessions', in amber, is the
 * project's sessions that need you, and the Editor's, in amber, is the files the editor's worktree
 * holds uncommitted, flagged until they are committed or discarded.
 */
const SectionTabs = ({
  project,
  uncommitted,
  needYou,
  overviewTab,
  compact,
}: {
  readonly project: Project;
  readonly uncommitted: number | null;
  readonly needYou: number;
  readonly overviewTab: RefObject<HTMLButtonElement | null>;
  /** The tabs sit on the Editor's 40px header row. */
  readonly compact: boolean;
}): ReactElement => {
  const trigger = compact ? compactTrigger : fullTrigger;
  const library = libraryCount(useProjectLibrary(project.id));
  const artifactCount = useProjectArtifacts(project.id).data?.length;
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
    <TabsList
      aria-label={`${project.name} sections`}
      className={compact ? 'h-full gap-0.5 border-b-0 px-0' : 'gap-0.5 border-b-0 px-2.5'}
    >
      <TabsTrigger ref={overviewTab} value="overview" className={trigger}>
        Overview
      </TabsTrigger>
      <TabsTrigger
        value="sessions"
        className={trigger}
        {...(needYou === 0 ? {} : { count: `${needYou} need you`, warn: true })}
      >
        Sessions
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
        value="artifacts"
        className={trigger}
        {...(artifactCount === undefined ? {} : { count: artifactCount })}
      >
        Artifacts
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

/** The width at and below which the Editor is a note: Chief's decision, phone width. */
const PHONE_QUERY = '(max-width: 760px)';

// a section kept mounted while another shows, so a switch keeps the picked plan, the open card and
// the Library's filters where they were
const kept = 'min-h-0 flex-1 data-[state=inactive]:hidden';

/**
 * The open project, one region beside the rail: the header across it with the section tabs, the
 * attach strip, then the section. Overview is the plans beside the board with the sessions along
 * its foot (or the clone's state while there is no workspace); Sessions the Sessions page for this
 * project alone; Plan the project's plans as a tree beside the picked item; Library is the project's own rules and runbooks; Credentials what
 * it runs on and what its sessions are given; Toolchains the languages its agents can use; Git
 * which of its agents' git actions wait for the owner, and the worktrees the hub kept for them;
 * Editor is VS Code on one of its worktrees, kept mounted once opened so a switch away and back
 * finds it as it was.
 */
const ProjectWorkspace = ({
  project,
  section,
  activity,
  running,
  fresh,
  editorPick,
  onEditorPick,
  onRemove,
}: {
  readonly project: Project;
  readonly section: ProjectSection;
  readonly activity: ProjectActivity;
  /** The page's one running state, which the Overview's rail, card panel and dock read. */
  readonly running: Running;
  readonly fresh: boolean;
  /** The worktree picked in the Editor on this visit; undefined opens the first. */
  readonly editorPick: number | undefined;
  readonly onEditorPick: (worktreeId: number) => void;
  readonly onRemove: () => void;
}): ReactElement => {
  const navigate = useNavigate();
  // Talk to lead pressed and not yet carried out: the Sessions tab takes the message box once it
  // shows; `start` when the project has no lead to talk to, so a new session is drafted first
  const [talk, setTalk] = useState<{ readonly start: boolean } | null>(null);
  const leads = useProjectLeads(project.id);
  // the project whose Editor has been shown on this visit: its frame stays mounted from then on
  const [editorSeen, setEditorSeen] = useState<number | null>(null);
  const overviewTab = useRef<HTMLButtonElement>(null);
  const library = useProjectLibrary(project.id);
  const editing = section === 'editor';
  // a phone gets only a note in the Editor, so it keeps the full header
  const phone = useMediaQuery(PHONE_QUERY);
  const compactHeader = editing && !phone;
  // where the Editor's buttons go on its one-row header (a portal target the header holds)
  const [editorActions, setEditorActions] = useState<HTMLElement | null>(null);
  const worktrees = useEditorWorktrees(project.id, editorPick, editing);
  useEffect(() => {
    if (editing) {
      setEditorSeen(project.id);
    }
  }, [editing, project.id]);
  // a request the Sessions tab never carried out (no agent to start a session) dies with the visit
  useEffect(() => {
    if (section !== 'sessions') {
      setTalk(null);
    }
  }, [section]);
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
              needYou={activity.attention}
              overviewTab={overviewTab}
              compact={compactHeader}
            />
          }
          {...(compactHeader
            ? {
                compact: {
                  branch: worktrees.rows?.[0]?.worktree.defaultBranch ?? null,
                  actions: setEditorActions,
                },
              }
            : {})}
          onOpenEditor={editing ? null : () => go('editor')}
          onTalkToLead={() => {
            // the project's newest lead, else the start panel for this project
            const lead = leads.data === undefined ? undefined : newestLead(leads.data, project.id);
            setTalk({ start: leads.data !== undefined && lead === undefined });
            inBackground(
              Promise.resolve(
                navigate(
                  lead === undefined
                    ? sectionPath(project.id, 'sessions')
                    : sessionPath(project.id, lead.id),
                ),
              ),
            );
          }}
        />
        <AttachStrip project={project} />
        {section === 'toolchains' ? null : (
          <MissingToolchainStrip
            projectId={project.id}
            ready={project.status === 'ready'}
            onOpenToolchains={() => go('toolchains')}
          />
        )}
        <TabsContent value="overview" forceMount className={`flex flex-col ${kept}`}>
          {project.status === 'ready' ? (
            <ProjectOverview key={project.id} project={project} running={running} />
          ) : (
            <CloneState project={project} onRemove={onRemove} />
          )}
        </TabsContent>
        <TabsContent value="sessions" className="flex min-h-0 flex-1 flex-col">
          <SessionsPage
            key={project.id}
            projectId={project.id}
            {...(talk === null ? {} : { talk })}
            onTalked={() => setTalk(null)}
          />
        </TabsContent>
        <TabsContent value="plan" className="flex min-h-0 flex-1 flex-col bg-region">
          <PlanTab project={project} key={project.id} />
        </TabsContent>
        <TabsContent value="library" forceMount className={`flex flex-col bg-rail ${kept}`}>
          <div className="mx-auto flex min-h-0 w-full max-w-[900px] flex-1 flex-col py-2 max-[1040px]:min-h-[480px]">
            <ProjectLibrary project={project} state={library} key={project.id} />
          </div>
        </TabsContent>
        <TabsContent value="artifacts" className="flex min-h-0 flex-1 flex-col">
          <ProjectArtifacts projectId={project.id} key={project.id} />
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
          className={`flex flex-col bg-region ${kept} max-[1040px]:h-[max(600px,100dvh)] max-[1040px]:flex-none max-[760px]:h-auto`}
        >
          <ProjectEditor
            key={project.id}
            project={project}
            worktrees={worktrees}
            visible={editing}
            phone={phone}
            actionsSlot={compactHeader ? editorActions : null}
            onOpenSessions={() => go('sessions')}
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
 * or /projects/:projectId/library, /artifacts, /credentials, /toolchains, /git and /editor for its other sections) filling the rest: its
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
  // the page's one running state: the rail's activity, the Overview's dock and the card panel's link.
  // Only the Overview shows what a working session is doing now, so only it follows their streams
  // (the Sessions tab opens its own socket for the session it shows).
  const onAllPulls = routeId === ALL_PULLS_ROUTE_WORD;
  const selectedId = routeId === undefined || onAllPulls ? null : Number(routeId);
  const running = useRunning({
    followProject: sectionOf(sectionWord) === 'overview' ? selectedId : null,
  });
  const [controls, setControls] = useState<RailControls>(initialRail);
  const [creating, setCreating] = useState(false);
  // projects created on this visit: once cloned and before anything runs they read Ready
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const [removing, setRemoving] = useState<Project | null>(null);
  // the worktree picked in each project's Editor on this visit
  const [editorPicks, setEditorPicks] = useState<ReadonlyMap<number, number>>(new Map());

  const runningByProject = usePauseAll().data?.runningByProject;
  const activity = useMemo(
    () => activityByProject(running.sessions, runningByProject ?? []),
    [running.sessions, runningByProject],
  );
  const activityOf = (id: number): ProjectActivity => activity.get(id) ?? quietProject;

  const list = projects.data;
  const allPulls = useAllPulls(list);
  const selected = list?.find((project) => project.id === selectedId) ?? null;
  // the Editor wants the page's whole width: its rail hides behind a tab and starts hidden
  const rail = useEditorRail(sectionOf(sectionWord) === 'editor' && selected !== null);

  // /projects opens the rail's first row, which orders by what is running: until the sessions have
  // loaded every project reads quiet and the first row would be a by-name pick, not the busiest
  const choosing = routeId === undefined && running.status === 'pending';
  const [first] =
    routeId === undefined && list !== undefined && !choosing
      ? railRows(list, activityOf, initialRail)
      : [];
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

  const centre = (): ReactElement =>
    selected === null ? (
      <NoProject projects={choosing ? undefined : list} onNew={() => setCreating(true)} />
    ) : (
      <ProjectWorkspace
        project={selected}
        section={section ?? 'overview'}
        activity={activityOf(selected.id)}
        running={running}
        fresh={fresh.has(selected.id)}
        editorPick={editorPicks.get(selected.id)}
        onEditorPick={(worktreeId) =>
          setEditorPicks(new Map([...editorPicks, [selected.id, worktreeId]]))
        }
        onRemove={() => setRemoving(selected)}
      />
    );

  return (
    <>
      <Regions columns={rail.columns} className={rail.className}>
        <div id={RAIL_ID} hidden={rail.hidden} className="contents">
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
            allPulls={railPullsOf(allPulls.loads, onAllPulls)}
          />
        </div>
        {onAllPulls ? <AllPullsPage all={allPulls} /> : centre()}
        <RailToggle rail={rail} needYou={projectsNeedingYou(list ?? [], activityOf)} />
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
