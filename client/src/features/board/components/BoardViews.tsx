import type { ReactElement, ReactNode } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';

import type { BoardPageModel } from '../useBoardPage';
import { CardPanel } from './CardPanel';
import { ClosedList } from './ClosedList';
import { Columns } from './Columns';
import { InlineComposer, NewCardSheet } from './Composer';
import { PhoneList, Sheet } from './Phone';
import { AgentFilter, AttentionBanner } from './Toolbar';

/*
 * The parts of a board that the global board at /board and a project's board on the project page
 * share: what the open card's panel shows, the one-group-at-a-time form, and the loading and failed
 * states. Each is driven by the model from useBoardPage, so both boards behave the same.
 */

/** The open card, or the closed list, as the side panel or the sheet shows it. */
export const PanelBody = ({ model }: { readonly model: BoardPageModel }): ReactElement => {
  const { selected, data, agents, projects, intent } = model;
  if (model.closedOpen) {
    return (
      <ClosedList
        data={data}
        agents={agents}
        projects={projects}
        onOpen={model.open}
        onBack={model.close}
      />
    );
  }
  if (selected === null) {
    return <p className="m-0 p-1 text-label text-faint">Open a card to see it here.</p>;
  }
  return (
    <CardPanel
      key={`${selected.id}:${intent.key}`}
      task={selected}
      data={data}
      agents={agents}
      projects={projects}
      intent={intent.intent}
      drafts={model.drafts}
      onOpen={model.open}
      onClose={model.close}
    />
  );
};

/**
 * The desktop board's main part: the waiting banner, the agent filter and link switch, and the
 * six columns with the inline composer. /board puts the card panel beside it, and a project's
 * board over it.
 */
export const ColumnsBoard = ({ model }: { readonly model: BoardPageModel }): ReactElement => (
  <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-hidden px-3.5 py-3">
    <AttentionBanner
      tasks={model.visible}
      selectedId={model.selected?.id ?? null}
      compact={false}
      onOpen={model.open}
    />
    <AgentFilter
      tasks={model.data.tasks}
      agentId={model.agentId}
      onAgent={model.setAgentId}
      linksMode={model.linksMode}
      onLinksMode={model.setLinksMode}
    />
    <Columns
      lanes={model.lanes}
      composerGroup={model.compose}
      composer={
        model.compose === null ? null : (
          <InlineComposer
            status={model.compose}
            agents={model.agents}
            projects={model.projects}
            projectId={model.newCardProject}
            onCreated={model.created}
            onClose={() => model.setCompose(null)}
          />
        )
      }
      allTasks={model.visible}
      linksMode={model.linksMode}
      onCompose={(group) => model.setCompose(group === 'queued' ? 'queued' : 'backlog')}
      onOpenClosed={model.openClosed}
      onDropTo={model.dropTo}
    />
  </main>
);

/**
 * The board one group at a time: the waiting banner, the group chips, that group's cards, and a
 * New card button, with the open card, the closed list or the new-card form in a sheet over it. A
 * phone shows both boards this way; a project's (`column`) has its card's sheet rise higher, with
 * no grab handle.
 */
export const ListBoard = ({
  model,
  column = false,
}: {
  readonly model: BoardPageModel;
  readonly column?: boolean;
}): ReactElement => {
  const dismiss = (): void => {
    model.setNewCardOpen(false);
    model.close();
  };
  let sheet: ReactElement | null = null;
  if (model.closedOpen || model.selected !== null) {
    sheet = (
      <Sheet label={model.closedOpen ? 'Closed cards' : 'Card'} column={column} onDismiss={dismiss}>
        <PanelBody model={model} />
      </Sheet>
    );
  } else if (model.newCardOpen) {
    sheet = (
      <Sheet label="New card" short onDismiss={dismiss}>
        <NewCardSheet
          agents={model.agents}
          projects={model.projects}
          projectId={model.newCardProject}
          onCreated={model.created}
          onClose={dismiss}
        />
      </Sheet>
    );
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <PhoneList
        lanes={model.lanes}
        allTasks={model.visible}
        groupKey={model.groupKey}
        onGroup={model.setGroupKey}
        onNewCard={() => model.setNewCardOpen(true)}
        onOpenClosed={model.openClosed}
        banner={
          <>
            {model.filterOpen ? (
              <AgentFilter
                tasks={model.data.tasks}
                agentId={model.agentId}
                onAgent={model.setAgentId}
                linksMode={model.linksMode}
                onLinksMode={model.setLinksMode}
              />
            ) : null}
            <AttentionBanner
              tasks={model.visible}
              selectedId={model.selected?.id ?? null}
              compact
              onOpen={model.open}
            />
          </>
        }
      />
      {sheet}
    </div>
  );
};

/** The board's read failing or still on its way; `children` once the cards are in. */
export const BoardLoad = ({
  model,
  children,
}: {
  readonly model: BoardPageModel;
  readonly children: ReactNode;
}): ReactElement => {
  if (model.failure !== null) {
    return <EmptyState title="The board did not load" description={model.failure} />;
  }
  if (model.loading) {
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner />
      </div>
    );
  }
  return <>{children}</>;
};
