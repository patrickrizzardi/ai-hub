import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { BoardScope } from './logic/state';
import { BoardUiProvider } from './components/BoardContext';
import { BoardLoad, ListBoard, PanelBody } from './components/BoardViews';
import { Columns } from './components/Columns';
import { InlineComposer } from './components/Composer';
import { AgentFilter, AttentionBanner } from './components/Toolbar';
import type { BoardPageModel } from './useBoardPage';
import { useAddressSelection, useBoardPage } from './useBoardPage';
import { useIsPhone } from './useIsPhone';

const allProjects: BoardScope = { kind: 'all' };

/** The bar over the board: what waits on the user, the agent filter on a phone, and New card. */
const Header = ({ model }: { readonly model: BoardPageModel }): ReactElement => (
  <div className="flex items-center gap-[18px] border-b border-line px-[18px] py-2.5 max-[760px]:gap-2 max-[760px]:px-3.5">
    <span className="flex items-center gap-2 text-ui text-dim max-[760px]:text-title max-[760px]:font-semibold max-[760px]:text-fg">
      <b className="font-medium text-fg">All projects</b>
    </span>
    {model.waitingCount > 0 && !model.list ? (
      <span className="rounded-[2px] bg-warn-soft px-[5px] py-[3px] font-mono text-micro leading-none font-medium text-warn">
        {model.waitingCount} waiting
      </span>
    ) : null}
    <span className="flex-1" />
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
    <aside
      aria-label="Card"
      className="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto border-l border-line bg-surface px-[18px] py-4"
    >
      <PanelBody model={model} />
    </aside>
  </div>
);

/**
 * The global task board: every project's cards in six columns, one band per project and a last
 * band for the cards with no project, with the open card beside them; one group at a time on a
 * phone. `?card=<id>` opens a card, which is how the Inbox links to one. A single project's board
 * is ProjectBoard, on the project page.
 */
export const BoardPage = (): ReactElement => {
  const phone = useIsPhone();
  const model = useBoardPage(allProjects, useAddressSelection(), phone);
  return (
    <BoardUiProvider value={model.ui}>
      <div className="relative flex h-full min-h-0 flex-col bg-bg">
        <Header model={model} />
        <BoardLoad model={model}>
          {phone ? <ListBoard model={model} /> : <DesktopBoard model={model} />}
        </BoardLoad>
      </div>
    </BoardUiProvider>
  );
};
