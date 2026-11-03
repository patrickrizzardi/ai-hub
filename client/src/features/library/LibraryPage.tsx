import type { ReactElement } from 'react';
import { useReducer, useState } from 'react';
import { useSearchParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';

import type { Rule, Runbook } from './api/types';
import {
  useAgent,
  useAgents,
  useBulkItemRolesPreview,
  useBulkPreview,
  useProjects,
  useRoles,
  useRules,
  useRunbooks,
} from './api/queries';
import { useLibrarySocket } from './api/useLibrarySocket';
import { AgentEditor } from './agent/AgentEditor';
import { BudgetPanel } from './agent/BudgetPanel';
import { NewAgentEditor } from './agent/NewAgentEditor';
import { BulkEditor } from './bulk/BulkEditor';
import { BulkItemEditor } from './bulk/BulkItemEditor';
import { BulkItemSide } from './bulk/BulkItemSide';
import { BulkSide } from './bulk/BulkSide';
import { ItemEditor } from './item/ItemEditor';
import { RuleSide, RunbookSide } from './item/ItemSide';
import type { ItemDraft } from './item/itemDraft';
import type { Section } from './LibrarySidebar';
import { LibrarySidebar } from './LibrarySidebar';
import type { AgentEdit } from './logic/agentDraft';
import { isRule } from './logic/libraryLists';
import {
  emptyStaged,
  pruneDeleted,
  stagedCounts,
  stagedReducer,
  toChanges,
  toRoleChanges,
} from './logic/staged';

const sections: ReadonlyArray<Section> = ['agents', 'rules', 'runbooks'];

/** An id from the address: a positive whole number, "new", or nothing. */
const parseId = (raw: string | null): number | 'new' | null => {
  if (raw === 'new') {
    return 'new';
  }
  const value = Number(raw);
  return raw !== null && Number.isInteger(value) && value > 0 ? value : null;
};

/**
 * Where the page is, kept in the address: ?section=rules&id=5, or id=new for a new item, with
 * &projectId=3 for a new item that starts in a project (the Projects page's New).
 */
const useLocation = (): {
  section: Section;
  id: number | 'new' | null;
  projectId: number | null;
  go: (section: Section, id: number | 'new' | null) => void;
} => {
  const [params, setParams] = useSearchParams();
  const raw = params.get('section');
  const section = sections.find((name) => name === raw) ?? 'agents';
  const id = parseId(params.get('id'));
  const project = parseId(params.get('projectId'));
  return {
    section,
    id,
    projectId: typeof project === 'number' ? project : null,
    go: (nextSection, nextId) =>
      setParams(
        nextId === null ? { section: nextSection } : { section: nextSection, id: String(nextId) },
      ),
  };
};

/**
 * The global rules or runbooks of a list: the only ones an agent can be given by hand, so the only
 * ones a bulk edit of agents offers (a project item reaches its project's sessions by itself).
 */
const globalOnly = <Item extends Rule | Runbook>(
  list: ReadonlyArray<Item> | undefined,
): Array<Item> => (list ?? []).filter((item) => item.projectId === null);

const AgentSide = ({ agentId }: { readonly agentId: number }): ReactElement | null => {
  const agent = useAgent(agentId);
  return agent.isSuccess ? <BudgetPanel key={agent.data.id} agent={agent.data} /> : null;
};

const Nothing = ({
  title,
  description,
  action,
}: {
  readonly title: string;
  readonly description: string;
  /** The one thing to do next, when there is one. */
  readonly action?: ReactElement;
}): ReactElement => (
  <EmptyState
    className="h-full"
    title={title}
    description={description}
    {...(action === undefined ? {} : { action })}
  />
);

/**
 * The Library: agents, rules and runbooks on the left, the open one's editor in the middle, and
 * its budget or usage on the right. The server is the source of truth: everything reloads over
 * GET on load and after a socket reconnect, and rowUpdated messages keep it current between.
 */
export const LibraryPage = (): ReactElement => {
  useLibrarySocket();
  const { section, id, projectId, go } = useLocation();
  const agents = useAgents();
  const rules = useRules();
  const runbooks = useRunbooks();
  const projects = useProjects();
  const [drafts, setDrafts] = useState<Readonly<Record<string, AgentEdit | ItemDraft>>>({});
  const [bulk, setBulk] = useState(false);
  const [picked, setPicked] = useState<ReadonlyArray<number>>([]);
  const roles = useRoles();
  const [rawStaged, dispatch] = useReducer(stagedReducer, emptyStaged);
  // What is ticked and staged belongs to the section it was made in, and the section lives in the
  // address, so Back, Forward and a link change it as the tabs do: any change of section ends bulk.
  const [bulkSection, setBulkSection] = useState(section);
  if (bulkSection !== section) {
    setBulkSection(section);
    setBulk(false);
    setPicked([]);
    dispatch({ type: 'reset' });
  }
  // an item deleted while staged leaves the staging here, the one place everything reads it from
  const idsOf = (
    rows: ReadonlyArray<{ id: number }> | undefined,
  ): ReadonlySet<number> | undefined => rows && new Set(rows.map((row) => row.id));
  const staged = pruneDeleted(rawStaged, {
    roles: idsOf(roles.data),
    rules: idsOf(rules.data),
    runbooks: idsOf(runbooks.data),
    projects: idsOf(projects.data),
  });
  const changes = toChanges(staged);
  // rules and runbooks are bulk-edited for their roles only; the ids are the ones still listed
  const itemKind = section === 'rules' ? 'rule' : 'runbook';
  const itemRows = (section === 'rules' ? rules.data : runbooks.data) ?? [];
  const pickedItems = itemRows.filter((row) => picked.includes(row.id));
  const inBulk = bulk && (section === 'agents' ? picked.length > 0 : pickedItems.length > 0);
  const roleChanges = toRoleChanges(staged);
  const preview = useBulkPreview(
    inBulk && section === 'agents' && changes !== null
      ? { agentIds: [...picked].sort((a, b) => a - b), changes }
      : null,
  );
  const itemPreview = useBulkItemRolesPreview(
    itemKind,
    inBulk && section !== 'agents' && roleChanges !== null
      ? { ids: pickedItems.map((row) => row.id).sort((a, b) => a - b), roles: roleChanges }
      : null,
  );

  const draftFor = <Draft,>(key: string): Draft | null =>
    (drafts[key] as Draft | undefined) ?? null;
  const setDraft =
    (key: string) =>
    (draft: AgentEdit | ItemDraft | null): void =>
      setDrafts((previous) => {
        const { [key]: _dropped, ...rest } = previous;
        return draft === null ? rest : { ...rest, [key]: draft };
      });
  const changeBulk = (next: boolean): void => {
    setBulk(next);
    setPicked([]);
    dispatch({ type: 'reset' });
  };
  const selectedId = typeof id === 'number' ? id : null;
  const pickedAgents = (agents.data ?? []).filter((agent) => picked.includes(agent.id));

  const itemPane = (
    kind: 'rule' | 'runbook',
    list: ReadonlyArray<Rule | Runbook> | undefined,
    loading: boolean,
  ): { main: ReactElement; side: ReactElement | null } => {
    if (bulk) {
      return inBulk
        ? {
            main: (
              <BulkItemEditor
                kind={kind}
                items={pickedItems}
                staged={staged}
                dispatch={dispatch}
                preview={itemPreview}
              />
            ),
            side: <BulkItemSide kind={kind} preview={itemPreview.data} />,
          }
        : {
            main: (
              <Nothing
                title={`Select ${kind}s to edit together`}
                description={`Tick ${kind}s on the left to add or remove roles on all of them. Changes are staged and reviewed before anything saves.`}
              />
            ),
            side: null,
          };
    }
    if (id === 'new') {
      // a new item started in a project keeps a draft apart from a new global one
      const key = `${kind}:new:${projectId ?? 'global'}`;
      return {
        main: (
          <ItemEditor
            key={key}
            kind={kind}
            item={null}
            presetProjectId={projectId}
            draft={draftFor<ItemDraft>(key)}
            onDraftChange={setDraft(key)}
            onCreated={(newId) => go(section, newId)}
            onDeleted={() => undefined}
          />
        ),
        side: null,
      };
    }
    const item = list?.find((row) => row.id === selectedId) ?? null;
    if (item === null) {
      return {
        main: loading ? (
          <Spinner className="m-auto" label={`Loading the ${kind}s`} />
        ) : (
          <Nothing
            {...(list?.length === 0
              ? {
                  title: `No ${kind}s yet`,
                  description: `A ${kind} you make is loaded by every agent that gets it, by role or by hand.`,
                }
              : {
                  title: `Pick a ${kind}`,
                  description: `Choose a ${kind} on the left, or make a new one.`,
                })}
            action={<Button onClick={() => go(section, 'new')}>New {kind}</Button>}
          />
        ),
        side: null,
      };
    }
    const key = `${kind}:${item.id}`;
    return {
      main: (
        <ItemEditor
          key={key}
          kind={kind}
          item={item}
          draft={draftFor<ItemDraft>(key)}
          onDraftChange={setDraft(key)}
          onCreated={() => undefined}
          onDeleted={() => {
            go(section, null);
            setDraft(key)(null);
          }}
        />
      ),
      side: isRule(item) ? <RuleSide rule={item} /> : <RunbookSide runbook={item} />,
    };
  };

  const agentPane = (): { main: ReactElement; side: ReactElement | null } => {
    if (bulk) {
      return inBulk
        ? {
            main: (
              <BulkEditor
                agents={pickedAgents}
                rules={globalOnly(rules.data)}
                runbooks={globalOnly(runbooks.data)}
                projects={projects.data ?? []}
                staged={staged}
                dispatch={dispatch}
                preview={preview}
              />
            ),
            side: <BulkSide agents={pickedAgents} preview={preview.data} />,
          }
        : {
            main: (
              <Nothing
                title="Select agents to edit together"
                description="Tick agents on the left. Changes are staged and reviewed before anything saves."
              />
            ),
            side: null,
          };
    }
    if (id === 'new') {
      return {
        main: (
          <NewAgentEditor
            key="agent:new"
            draft={draftFor<AgentEdit>('agent:new')}
            onDraftChange={setDraft('agent:new')}
            onCreated={(newId) => go('agents', newId)}
          />
        ),
        side: null,
      };
    }
    if (selectedId === null) {
      return {
        main:
          agents.data?.length === 0 ? (
            <Nothing
              title="No agents yet"
              description="An agent is a name, a model and a definition. Make the first one, then give it tools, rules and projects."
              action={<Button onClick={() => go('agents', 'new')}>New agent</Button>}
            />
          ) : (
            <Nothing title="Pick an agent" description="Choose an agent on the left to edit it." />
          ),
        side: null,
      };
    }
    const key = `agent:${selectedId}`;
    return {
      main: (
        <AgentEditor
          key={key}
          agentId={selectedId}
          draft={draftFor<AgentEdit>(key)}
          onDraftChange={setDraft(key)}
          onOpenItem={(kind, itemId) => go(kind === 'rule' ? 'rules' : 'runbooks', itemId)}
          onNewItem={(kind) => go(kind === 'rule' ? 'rules' : 'runbooks', 'new')}
          onDeleted={() => {
            go('agents', null);
            setDraft(key)(null);
          }}
        />
      ),
      side: <AgentSide agentId={selectedId} />,
    };
  };

  const pane =
    section === 'agents'
      ? agentPane()
      : itemPane(
          section === 'rules' ? 'rule' : 'runbook',
          section === 'rules' ? rules.data : runbooks.data,
          section === 'rules' ? rules.isPending : runbooks.isPending,
        );

  return (
    <Regions columns="260px minmax(0,1fr) 300px" className="max-lg:h-auto max-lg:grid-cols-1">
      <Panel tone="rail" aria-label="Library" className="max-lg:max-h-[50vh]">
        <LibrarySidebar
          section={section}
          onSectionChange={(next) => go(next, null)}
          selectedId={selectedId}
          onSelect={(next) => go(section, next)}
          onNew={() => {
            changeBulk(false);
            go(section, 'new');
          }}
          bulk={bulk}
          onBulkChange={changeBulk}
          picked={picked}
          onPickedChange={setPicked}
          stagedCount={stagedCounts(staged).total}
        />
      </Panel>
      <Panel aria-label="Editor" className="max-lg:h-[760px]">
        {pane.main}
      </Panel>
      <Panel tone="rail" aria-label="Details">
        {pane.side === null ? null : (
          <div className="grid content-start gap-3.5 overflow-auto border-b border-line-solid px-4 pt-4 pb-4">
            {pane.side}
          </div>
        )}
      </Panel>
    </Regions>
  );
};
