import { plural } from '@/lib/words';
import type { UseQueryResult } from '@tanstack/react-query';
import { useQueries } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { EditorFrame } from '@/components/ui/EditorFrame';
import { SaveState } from '@/components/ui/SaveState';
import { Spinner } from '@/components/ui/Spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { inBackground } from '@/lib/background';

import { libraryKeys } from '../api/cache';
import type { ApiError } from '../api/http';
import { useRequest } from '../api/http';
import type { Agent, AgentDetailView, BulkPreview, Project, Rule, Runbook } from '../api/types';
import { useBulkSave, useTools } from '../api/queries';
import type { Staged, StagedAction } from '../logic/staged';
import { stagedCounts, toChanges } from '../logic/staged';
import { BulkIdentity, BulkItems, BulkProjects, BulkTools } from './BulkTabs';
import { ReviewDialog } from './ReviewDialog';
import { stagedSummary } from './stagedSummary';

const tabContent = 'flex min-h-0 flex-1 flex-col gap-4 data-[state=inactive]:hidden';

/** Every selected agent's detail, which says (as the server computes it) what each one gets. */
export const useAgentDetails = (
  ids: ReadonlyArray<number>,
): Array<UseQueryResult<AgentDetailView, ApiError>> => {
  const request = useRequest();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: libraryKeys.agent(id),
      queryFn: async (): Promise<AgentDetailView> => request('GET', `/agents/${id}`),
    })),
  });
};

/** How many of the details get each rule or runbook, counting each agent once. */
const haveCounts = (
  details: ReadonlyArray<AgentDetailView>,
  kind: 'rules' | 'runbooks',
): Map<number, number> => {
  const counts = new Map<number, number>();
  for (const detail of details) {
    const attached = new Set(
      detail[kind].groups.flatMap((group) =>
        group.items.filter((item) => item.attached).map((item) => item.id),
      ),
    );
    for (const id of attached) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
};

interface BulkEditorProps {
  readonly agents: ReadonlyArray<Agent>;
  readonly rules: ReadonlyArray<Rule>;
  readonly runbooks: ReadonlyArray<Runbook>;
  readonly projects: ReadonlyArray<Project>;
  readonly staged: Staged;
  readonly dispatch: (action: StagedAction) => void;
  readonly preview: UseQueryResult<BulkPreview, ApiError>;
}

/**
 * Bulk edit: the single-agent editor's tabs over every selected agent. Ticks stage changes and
 * each tab counts its own; "Review and save" shows the server's preview, and the save applies all
 * of it to every agent or none.
 */
export const BulkEditor = ({
  agents,
  rules,
  runbooks,
  projects,
  staged,
  dispatch,
  preview,
}: BulkEditorProps): ReactElement => {
  const [reviewing, setReviewing] = useState(false);
  const tools = useTools();
  const save = useBulkSave();
  const toolLabels = new Map(
    (tools.data?.groups ?? []).flatMap((group) =>
      group.tools.map((tool) => [tool.name, tool.label]),
    ),
  );
  const details = useAgentDetails(agents.map((agent) => agent.id));
  const loaded = details.every((detail) => detail.isSuccess);
  const failed = details.filter((detail) => detail.isError);
  // what the Rules and Runbooks tabs show until every agent's detail is in: the spinner, or the
  // failure with a retry, since a detail that failed never finishes loading by itself
  const waiting =
    failed.length > 0 ? (
      <EmptyState
        className="h-full"
        title="What each agent gets could not be loaded"
        description={failed[0]?.error.message ?? ''}
        action={
          <Button
            onClick={() =>
              inBackground(Promise.all(failed.map(async (detail) => detail.refetch())))
            }
          >
            Try again
          </Button>
        }
      />
    ) : (
      <Spinner label="Loading what each agent gets" />
    );
  const loadedDetails = details.flatMap((detail) =>
    detail.data === undefined ? [] : [detail.data],
  );
  const counts = stagedCounts(staged);
  const changes = toChanges(staged);
  const context = { agents, staged, dispatch };
  const onSave = (): void => {
    if (changes === null) {
      return;
    }
    save.mutate(
      { agentIds: agents.map((agent) => agent.id), changes },
      {
        onSuccess: () => {
          dispatch({ type: 'reset' });
          setReviewing(false);
        },
      },
    );
  };
  const tab = (value: string, label: string, count: number): ReactElement => (
    <TabsTrigger value={value} {...(count > 0 ? { count, staged: true } : {})}>
      {label}
    </TabsTrigger>
  );

  return (
    <Tabs defaultValue="identity" className="h-full">
      <EditorFrame
        title={`Editing ${plural(agents.length, 'agent')}`}
        subtitle={
          <span className="flex flex-wrap gap-1.5">
            {agents.map((agent) => (
              <Badge key={agent.id} tone="accent">
                {agent.name}
              </Badge>
            ))}
          </span>
        }
        status={
          <SaveState
            status={counts.total > 0 ? 'staged' : 'saved'}
            {...(counts.total > 0 ? { detail: plural(counts.total, 'change') } : {})}
            tip="Bulk changes are staged, not saved as you tick, so a stray click never edits several agents at once."
          />
        }
        tabs={
          <TabsList aria-label="Bulk edit settings">
            {tab('identity', 'Identity', counts.identity)}
            {tab('tools', 'Tools', counts.tools)}
            {tab('rules', 'Rules', counts.rules)}
            {tab('runbooks', 'Runbooks', counts.runbooks)}
            {tab('projects', 'Projects', counts.projects)}
          </TabsList>
        }
        footNote={stagedSummary(counts.total, plural(agents.length, 'agent'))}
        footActions={
          <>
            <Button
              variant="secondary"
              disabled={counts.total === 0}
              onClick={() => dispatch({ type: 'reset' })}
            >
              Discard
            </Button>
            <Button disabled={counts.total === 0} onClick={() => setReviewing(true)}>
              Review and save
            </Button>
          </>
        }
      >
        <TabsContent value="identity" className={tabContent}>
          <BulkIdentity {...context} />
        </TabsContent>
        <TabsContent value="tools" className={tabContent}>
          {tools.isSuccess ? (
            <BulkTools {...context} groups={tools.data.groups} />
          ) : (
            <Spinner label="Loading the tools" />
          )}
        </TabsContent>
        <TabsContent value="rules" className={tabContent}>
          {loaded ? (
            <BulkItems
              {...context}
              kind="rule"
              items={rules}
              have={haveCounts(loadedDetails, 'rules')}
              preview={preview.data}
            />
          ) : (
            waiting
          )}
        </TabsContent>
        <TabsContent value="runbooks" className={tabContent}>
          {loaded ? (
            <BulkItems
              {...context}
              kind="runbook"
              items={runbooks}
              have={haveCounts(loadedDetails, 'runbooks')}
              preview={preview.data}
            />
          ) : (
            waiting
          )}
        </TabsContent>
        <TabsContent value="projects" className={tabContent}>
          <BulkProjects {...context} projects={projects} />
        </TabsContent>
      </EditorFrame>
      <ReviewDialog
        open={reviewing}
        onOpenChange={setReviewing}
        count={agents.length}
        toolLabels={toolLabels}
        preview={preview.data}
        previewError={preview.isError ? preview.error.message : null}
        saving={save.isPending}
        saveError={save.isError ? save.error.message : null}
        onSave={onSave}
      />
    </Tabs>
  );
};
