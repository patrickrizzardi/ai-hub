import type { ReactElement } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';

import { BoardUiProvider } from './components/BoardContext';
import { CardPanel } from './components/CardPanel';
import { ClosedList } from './components/ClosedList';
import { Columns } from './components/Columns';
import { InlineComposer, NewCardSheet } from './components/Composer';
import { SelectField } from './components/Controls';
import { PhoneList, Sheet } from './components/Phone';
import { AgentFilter, AttentionBanner, PlanStrip } from './components/Toolbar';
import type { BoardPageModel } from './useBoardPage';
import { useBoardPage } from './useBoardPage';

const PanelBody = ({ model }: { readonly model: BoardPageModel }): ReactElement => {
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

/** The bar over the board: which project (or all of them), what waits on the user, and New card. */
const Header = ({ model }: { readonly model: BoardPageModel }): ReactElement => {
  const { scope, projects } = model;
  return (
    <div className="flex items-center gap-[18px] border-b border-line px-[18px] py-2.5 max-[760px]:gap-2 max-[760px]:px-3.5">
      <span className="flex items-center gap-2 text-ui text-dim max-[760px]:text-title max-[760px]:font-semibold max-[760px]:text-fg">
        {scope?.kind === 'project' ? (
          <>
            <span className="max-[760px]:hidden">Projects /</span>
            <span className="w-40 max-[760px]:w-auto">
              <SelectField
                aria-label="Project"
                value={String(scope.projectId)}
                onChange={(event) => model.setScope('project', Number(event.target.value))}
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </SelectField>
            </span>
          </>
        ) : (
          <b className="font-medium text-fg">All projects</b>
        )}
      </span>
      {model.waitingCount > 0 && !model.phone ? (
        <span className="rounded-[2px] bg-warn-soft px-[5px] py-[3px] font-mono text-micro leading-none font-medium text-warn">
          {model.waitingCount} waiting
        </span>
      ) : null}
      <span className="flex-1" />
      <SegmentedControl
        aria-label="Board scope"
        value={scope?.kind === 'all' ? 'all' : 'project'}
        onValueChange={(next) => model.setScope(next)}
        segments={[
          { value: 'project', label: model.phone ? 'Project' : 'This project' },
          { value: 'all', label: model.phone ? 'All' : 'All projects' },
        ]}
      />
      <button
        type="button"
        aria-label="Filter by agent"
        aria-pressed={model.filterOpen}
        onClick={() => model.setFilterOpen(!model.filterOpen)}
        className="hidden size-[30px] place-items-center rounded-control bg-surface text-dim hover:bg-hover hover:text-fg max-[760px]:grid"
      >
        <Icon name="search" size={15} />
      </button>
      <button
        type="button"
        aria-label="New card"
        onClick={() => model.setCompose('backlog')}
        className="grid size-[30px] place-items-center rounded-control bg-surface text-dim hover:bg-hover hover:text-fg max-[760px]:hidden"
      >
        <Icon name="plus" size={15} />
      </button>
    </div>
  );
};

const composerFor = (model: BoardPageModel): ReactElement | null => {
  if (model.compose === null) {
    return null;
  }
  const projectId = model.scope?.kind === 'project' ? model.scope.projectId : null;
  return (
    <InlineComposer
      status={model.compose}
      agents={model.agents}
      projects={model.projects}
      projectId={projectId}
      pickProject={model.scope?.kind === 'all'}
      onCreated={model.created}
      onClose={() => model.setCompose(null)}
    />
  );
};

const DesktopBoard = ({ model }: { readonly model: BoardPageModel }): ReactElement => (
  // the panel narrows with the window, from 400px down to 320px, before the columns have to give
  <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(320px,28vw,400px)]">
    <main className="flex min-h-0 min-w-0 flex-col gap-2.5 overflow-hidden px-3.5 py-3">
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
      {model.scope?.kind === 'project' ? <PlanStrip data={model.data} /> : null}
      <Columns
        lanes={model.lanes}
        composerGroup={model.compose}
        composer={composerFor(model)}
        allTasks={model.visible}
        linksMode={model.linksMode}
        onCompose={(group) => model.setCompose(group === 'queued' ? 'queued' : 'backlog')}
        onOpenClosed={model.openClosed}
        onDropTo={model.dropTo}
      />
    </main>
    <aside
      aria-label="Card"
      className="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto border-l border-line bg-surface px-[18px] py-4"
    >
      <PanelBody model={model} />
    </aside>
  </div>
);

const PhoneBoard = ({ model }: { readonly model: BoardPageModel }): ReactElement => {
  const projectId = model.scope?.kind === 'project' ? model.scope.projectId : null;
  const dismiss = (): void => {
    model.setNewCardOpen(false);
    model.close();
  };
  let sheet: ReactElement | null = null;
  if (model.closedOpen || model.selected !== null) {
    sheet = (
      <Sheet label={model.closedOpen ? 'Closed cards' : 'Card'} onDismiss={dismiss}>
        <PanelBody model={model} />
      </Sheet>
    );
  } else if (model.newCardOpen) {
    sheet = (
      <Sheet label="New card" short onDismiss={dismiss}>
        <NewCardSheet
          agents={model.agents}
          projects={model.projects}
          projectId={projectId}
          pickProject={model.scope?.kind === 'all'}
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

const BoardBody = ({ model }: { readonly model: BoardPageModel }): ReactElement => {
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
  return model.phone ? <PhoneBoard model={model} /> : <DesktopBoard model={model} />;
};

/** The task board: the cards of one project or of all of them, in six columns, with the open card beside them. */
export const BoardPage = (): ReactElement => {
  const model = useBoardPage();
  return (
    <BoardUiProvider value={model.ui}>
      <div className="relative flex h-full min-h-0 flex-col bg-bg">
        <Header model={model} />
        <BoardBody model={model} />
      </div>
    </BoardUiProvider>
  );
};
