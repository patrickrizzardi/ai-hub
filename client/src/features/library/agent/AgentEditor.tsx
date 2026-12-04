import type { ReactElement } from 'react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EditorFrame } from '@/components/ui/EditorFrame';
import { ItemId } from '@/components/ui/ItemId';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import type { SaveStatus } from '@/components/ui/SaveState';
import { SaveState } from '@/components/ui/SaveState';
import { Spinner } from '@/components/ui/Spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { inBackground } from '@/lib/background';

import type { AgentDetailView, Project, Rule, Runbook } from '../api/types';
import {
  useAgent,
  useDeleteAgent,
  useProjects,
  useRules,
  useRunbooks,
  useSaveAgent,
  useTools,
} from '../api/queries';
import { DeleteDialog } from '../components/DeleteDialog';
import type { AgentDraft, AgentEdit, GroupKind } from '../logic/agentDraft';
import type { HeldTools } from '../logic/hubTools';
import { attachedToolCount, isToolOn } from '../logic/hubTools';
import {
  descriptionBody,
  draftFromAgent,
  isDraftDirty,
  lensBody,
  lensProblem,
  isItemTicked,
  rebaseEdit,
  setMembers,
  toggleItem,
} from '../logic/agentDraft';
import { useMcpServers } from '../../mcpServers/api/queries';
import { useRoleOptions } from '../roles/useRoleOptions';
import { boardHeldTools } from '@shared/validation/Board';
import { isLineGrantedHubTool } from '@shared/validation/Claude';
import { BoardTab } from './BoardTab';
import { IdentityTab } from './IdentityTab';
import { McpTab } from './McpTab';
import { effectiveProjectCount, effectiveProjectIds } from '../logic/projectSections';
import { ProjectsTab } from './ProjectsTab';
import { byName } from '../logic/libraryLists';
import type { ProjectItemGroup } from './RoleItemsTab';
import { RoleItemsTab } from './RoleItemsTab';
import { ToolsTab } from './ToolsTab';

type Tab = 'identity' | 'tools' | 'mcp' | 'rules' | 'runbooks' | 'projects' | 'board';

/** The tab an address opens on: ?tab=board from a link that sets a lens, else Identity. */
const tabFromAddress = (tab: string | null): Tab => (tab === 'board' ? 'board' : 'identity');

const dispatchTool = 'mcp__hub__dispatch_agent';

const tabContent = 'flex min-h-0 flex-1 flex-col gap-4 data-[state=inactive]:hidden';

/** How many items of a Rules or Runbooks tab the draft attaches, each once. */
const tickedCount = (
  groups: AgentDetailView['rules']['groups'] | AgentDetailView['runbooks']['groups'],
  draft: AgentDraft,
  kind: 'rule' | 'runbook',
): number =>
  groups.reduce(
    (total, group) =>
      total + group.items.filter((item) => isItemTicked(draft, kind, item.id, group.kind)).length,
    0,
  );

/**
 * The own rules and runbooks of each project the agent may use (its direct links and its org
 * group's), for the locked groups at the foot of its Rules and Runbooks tabs. Read from the
 * Library's lists, which carry each item's project; a project with none of a kind has no group of it. An item's figure is what
 * the agent's own tabs count: a rule's content, a runbook's header.
 */
const projectItemGroups = (
  reachableProjectIds: ReadonlyArray<number>,
  {
    projects = [],
    rules = [],
    runbooks = [],
  }: {
    readonly projects: ReadonlyArray<Project> | undefined;
    readonly rules: ReadonlyArray<Rule> | undefined;
    readonly runbooks: ReadonlyArray<Runbook> | undefined;
  },
): {
  readonly rules: ReadonlyArray<ProjectItemGroup>;
  readonly runbooks: ReadonlyArray<ProjectItemGroup>;
} => {
  const shared = { attached: true, byHand: false, excluded: false, alsoRoleIds: [] };
  const attached = projects
    .filter((project) => reachableProjectIds.includes(project.id))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const groups = (
    items: (project: Project) => ReadonlyArray<ProjectItemGroup['items'][number]>,
  ): Array<ProjectItemGroup> =>
    attached.flatMap((project) => {
      const own = items(project);
      return own.length === 0
        ? []
        : [{ project: { id: project.id, name: project.name }, items: own }];
    });
  return {
    rules: groups((project) =>
      byName(rules.filter((rule) => rule.projectId === project.id)).map((rule) => ({
        ...shared,
        id: rule.id,
        name: rule.name,
        description: rule.description,
        tokens: rule.contentTokens,
        trigger: rule.trigger.by,
      })),
    ),
    runbooks: groups((project) =>
      byName(runbooks.filter((runbook) => runbook.projectId === project.id)).map((runbook) => ({
        ...shared,
        id: runbook.id,
        name: runbook.name,
        description: runbook.description,
        tokens: runbook.headerTokens,
      })),
    ),
  };
};

const saveStatus = (dirty: boolean, saving: boolean, failed: boolean): SaveStatus => {
  if (saving) {
    return 'saving';
  }
  if (failed) {
    return 'error';
  }
  return dirty ? 'unsaved' : 'saved';
};

interface AgentEditorProps {
  readonly agentId: number;
  /** The unsaved edits to this agent, kept by the page so switching away does not lose them. */
  readonly draft: AgentEdit | null;
  readonly onDraftChange: (draft: AgentEdit | null) => void;
  readonly onOpenItem: (kind: 'rule' | 'runbook', id: number) => void;
  /** Opens a new rule or runbook, for a tab with none to attach. */
  readonly onNewItem: (kind: 'rule' | 'runbook') => void;
  /** The agent was deleted: the page selects nothing and drops its draft. */
  readonly onDeleted: () => void;
}

/** Delete in the head, and the confirm it opens. */
const DeleteAgent = ({
  agent,
  onDeleted,
}: {
  readonly agent: AgentDetailView;
  readonly onDeleted: () => void;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const remove = useDeleteAgent(onDeleted);
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
        Delete
      </Button>
      <DeleteDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          remove.reset();
        }}
        title={`Delete the ${agent.name} agent?`}
        description={`${agent.live ? 'It is in a live session right now. ' : ''}Its roles and attachments go with it; rules and runbooks stay in the library. This cannot be undone.`}
        pending={remove.isPending}
        error={remove.isError ? remove.error.message : null}
        onConfirm={() => remove.mutate(agent.id)}
      />
    </>
  );
};

/** One agent in the tabbed editor. Nothing saves until Save; the save returns the row. */
export const AgentEditor = (props: AgentEditorProps): ReactElement => {
  const agent = useAgent(props.agentId);
  if (agent.isPending) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner label="Loading the agent" />
      </div>
    );
  }
  if (agent.isError) {
    return (
      <EmptyState
        className="h-full"
        title="This agent could not be loaded"
        description={agent.error.message}
        action={<Button onClick={() => inBackground(agent.refetch())}>Try again</Button>}
      />
    );
  }
  return <LoadedAgentEditor {...props} agent={agent.data} />;
};

/** The Tools tab's trigger: its badge counts catalog tools the way the tab does, so the two match. */
const ToolsTabTrigger = ({
  catalog,
  tools,
  granted,
  held,
}: {
  readonly catalog: ReturnType<typeof useTools>;
  readonly tools: ReadonlyArray<string>;
  readonly granted: ReadonlyArray<string>;
  readonly held: HeldTools;
}): ReactElement =>
  catalog.isSuccess ? (
    <TabsTrigger value="tools" count={attachedToolCount(catalog.data.groups, tools, granted, held)}>
      Tools
    </TabsTrigger>
  ) : (
    <TabsTrigger value="tools">Tools</TabsTrigger>
  );

/** The foot's note: a failed save first, else that there are changes. */
const footNote = (error: string | null): ReactElement | string =>
  error === null ? (
    'Unsaved changes'
  ) : (
    <span role="alert" className="text-crit">
      {error}
    </span>
  );

/** The editor's foot while there is something to save or a save failed: the note and the buttons. */
const saveBar = ({
  dirty,
  canSave,
  pending,
  error,
  onDiscard,
  onSave,
}: {
  readonly dirty: boolean;
  /** Dirty, and nothing in the draft the server would refuse (a lens the schema rejects). */
  readonly canSave: boolean;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}): { footNote?: ReactElement | string; footActions?: ReactElement } =>
  dirty || error !== null
    ? {
        footNote: footNote(error),
        footActions: (
          <>
            <Button variant="secondary" disabled={pending} onClick={onDiscard}>
              Discard
            </Button>
            <Button disabled={pending || !canSave} onClick={onSave}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </>
        ),
      }
    : {};

const LoadedAgentEditor = ({
  agent,
  draft: storedEdit,
  onDraftChange,
  onOpenItem,
  onNewItem,
  onDeleted,
}: AgentEditorProps & { readonly agent: AgentDetailView }): ReactElement => {
  // a link that sets a lens (the Org page's Verifiers view) opens on the Board tab
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => tabFromAddress(params.get('tab')));
  const tools = useTools();
  const projects = useProjects();
  const mcpServers = useMcpServers();
  const { roles } = useRoleOptions();
  const rules = useRules();
  const globs = new Map(
    (rules.data ?? []).flatMap((rule) =>
      rule.trigger.by === 'GLOB' ? [[rule.id, rule.trigger.globs] as const] : [],
    ),
  );
  const runbooks = useRunbooks();
  // each item's text by id, which the opened row of a Rules or Runbooks tab previews
  const ruleContents = new Map((rules.data ?? []).map((rule) => [rule.id, rule.content]));
  const runbookContents = new Map(
    (runbooks.data ?? []).map((runbook) => [runbook.id, runbook.content]),
  );
  const save = useSaveAgent();
  // the stored edit is carried onto the agent as it is saved now (a bulk save or another tab may
  // have changed it since the edit began), so Save never writes the old values back
  const edit = storedEdit === null ? null : rebaseEdit(storedEdit, agent);
  const draft = edit?.draft ?? draftFromAgent(agent);
  const projectGroups = projectItemGroups(
    effectiveProjectIds(draft.projectIds, agent.groupProjects),
    {
      projects: projects.data,
      rules: rules.data,
      runbooks: runbooks.data,
    },
  );
  const dropped = edit?.dropped ?? [];
  const dirty = isDraftDirty(draft, agent);
  // the schema's own message, shown under the field, and the reason Save is held
  const lensError = lensProblem(draft.verifierLens);
  const canSave = dirty && lensError === null;
  const keep = (next: AgentDraft, droppedNow: ReadonlyArray<string>): void =>
    onDraftChange(
      isDraftDirty(next, agent) || droppedNow.length > 0
        ? { base: draftFromAgent(agent), draft: next, dropped: droppedNow }
        : null,
    );
  const change = (next: AgentDraft): void => keep(next, dropped);
  const toggle =
    (kind: 'rule' | 'runbook') =>
    (id: number, group: GroupKind): void =>
      change(toggleItem(draft, kind, id, group));
  const toggleGroup =
    (kind: 'rule' | 'runbook') =>
    (ids: ReadonlyArray<number>, group: GroupKind, tick: boolean): void =>
      change(
        ids.reduce(
          (next, id) =>
            isItemTicked(next, kind, id, group) === tick ? next : toggleItem(next, kind, id, group),
          draft,
        ),
      );
  // The tools the draft's board settings hold ticked, from the unsaved draft so a lock appears the
  // moment a grant is ticked.
  const held: HeldTools = new Map(
    boardHeldTools({
      boardScope: draft.boardScope,
      grants: draft.boardGrants,
      boardAdmin: draft.boardAdmin,
    }).map(({ tool, by }) => [tool, by] as const),
  );
  const dispatchOn = isToolOn(dispatchTool, draft.tools, agent.grantedHubTools, held);
  const knownRoles = new Set(roles.map((role) => role.id));
  // a server deleted while this draft was open is dropped rather than sent; the list, once read, is the truth
  const knownMcpServers = new Set((mcpServers.data ?? []).map((server) => server.id));
  const onSave = (): void => {
    save.mutate(
      // a role deleted while this draft was open is dropped rather than sent
      {
        id: agent.id,
        body: {
          ...draft,
          // the lines grant the line-granted hub tools, so the UI never adds one: only one already
          // stored is sent back, because an update replaces the list. An attach-granted one is
          // ticked here like any other tool.
          tools: [
            ...draft.tools.filter((name) => !isLineGrantedHubTool(name)),
            ...agent.tools.filter(isLineGrantedHubTool),
          ],
          description: descriptionBody(draft.description),
          verifierLens: lensBody(draft.verifierLens),
          roleIds: draft.roleIds.filter((id) => knownRoles.has(id)),
          mcpServerIds:
            mcpServers.data === undefined
              ? draft.mcpServerIds
              : draft.mcpServerIds.filter((id) => knownMcpServers.has(id)),
        },
      },
      { onSuccess: () => onDraftChange(null) },
    );
  };

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="h-full">
      <EditorFrame
        title={agent.name}
        titleId={<ItemId id={agent.id} kind="agent" />}
        subtitle={draft.description.trim() || 'No description yet'}
        status={
          <SaveState
            status={saveStatus(dirty, save.isPending, save.isError)}
            {...(agent.definitionTokens === null && !dirty ? { detail: 'counting tokens' } : {})}
          />
        }
        actions={<DeleteAgent agent={agent} onDeleted={onDeleted} />}
        tabs={
          <TabsList aria-label="Agent settings">
            <TabsTrigger value="identity">Identity</TabsTrigger>
            <ToolsTabTrigger
              catalog={tools}
              tools={draft.tools}
              granted={agent.grantedHubTools}
              held={held}
            />
            <TabsTrigger value="mcp" count={draft.mcpServerIds.length}>
              MCP
            </TabsTrigger>
            <TabsTrigger value="rules" count={tickedCount(agent.rules.groups, draft, 'rule')}>
              Rules
            </TabsTrigger>
            <TabsTrigger
              value="runbooks"
              count={tickedCount(agent.runbooks.groups, draft, 'runbook')}
            >
              Runbooks
            </TabsTrigger>
            <TabsTrigger
              value="projects"
              count={effectiveProjectCount(draft.projectIds, agent.groupProjects)}
            >
              Projects
            </TabsTrigger>
            <TabsTrigger value="board" count={draft.boardGrants.length}>
              Board
            </TabsTrigger>
          </TabsList>
        }
        {...saveBar({
          dirty,
          canSave,
          pending: save.isPending,
          error: save.isError ? save.error.message : null,
          onDiscard: () => onDraftChange(null),
          onSave,
        })}
      >
        {dropped.length === 0 ? null : (
          <InlineNotice
            tone="warn"
            actions={
              <Button variant="ghost" size="sm" onClick={() => keep(draft, [])}>
                Dismiss
              </Button>
            }
          >
            This agent changed elsewhere while you were editing. Your edits to {dropped.join(', ')}{' '}
            were replaced by the saved values.
          </InlineNotice>
        )}
        <TabsContent value="identity" className={tabContent}>
          <IdentityTab
            draft={draft}
            definitionTokens={agent.definitionTokens}
            onDraftChange={change}
          />
        </TabsContent>
        <TabsContent value="tools" className={tabContent}>
          {tools.isSuccess ? (
            <ToolsTab
              agentId={agent.id}
              agentName={agent.name}
              groups={tools.data.groups}
              tools={draft.tools}
              granted={agent.grantedHubTools}
              held={held}
              grants={draft.boardGrants}
              onToolsChange={(names, attach) =>
                change({ ...draft, tools: setMembers(draft.tools, names, attach) })
              }
            />
          ) : (
            <Spinner label="Loading the tools" />
          )}
        </TabsContent>
        <TabsContent value="mcp" className={tabContent}>
          <McpTab
            mcpServerIds={draft.mcpServerIds}
            onToggle={(id, attach) =>
              change({ ...draft, mcpServerIds: setMembers(draft.mcpServerIds, [id], attach) })
            }
          />
        </TabsContent>
        <TabsContent value="rules" className={tabContent}>
          <RoleItemsTab
            kind="rule"
            groups={agent.rules.groups}
            draft={draft}
            roles={roles}
            globs={globs}
            contents={ruleContents}
            savedRoleIds={agent.roleIds}
            onToggle={toggle('rule')}
            onToggleGroup={toggleGroup('rule')}
            onOpen={(id) => onOpenItem('rule', id)}
            onNew={() => onNewItem('rule')}
            projectGroups={projectGroups.rules}
          />
        </TabsContent>
        <TabsContent value="runbooks" className={tabContent}>
          <RoleItemsTab
            kind="runbook"
            groups={agent.runbooks.groups}
            draft={draft}
            roles={roles}
            globs={globs}
            contents={runbookContents}
            savedRoleIds={agent.roleIds}
            onToggle={toggle('runbook')}
            onToggleGroup={toggleGroup('runbook')}
            onOpen={(id) => onOpenItem('runbook', id)}
            onNew={() => onNewItem('runbook')}
            projectGroups={projectGroups.runbooks}
          />
        </TabsContent>
        <TabsContent value="projects" className={tabContent}>
          {projects.isSuccess ? (
            <ProjectsTab
              projects={projects.data}
              projectIds={draft.projectIds}
              groupProjects={agent.groupProjects}
              onToggle={(id, link) =>
                change({ ...draft, projectIds: setMembers(draft.projectIds, [id], link) })
              }
            />
          ) : (
            <Spinner label="Loading the projects" />
          )}
        </TabsContent>
        <TabsContent value="board" className={tabContent}>
          <BoardTab
            agentId={agent.id}
            draft={draft}
            lensError={lensError}
            dispatchOn={dispatchOn}
            onDraftChange={change}
            onOpenTools={() => setTab('tools')}
          />
        </TabsContent>
      </EditorFrame>
    </Tabs>
  );
};
