import type { ReactElement } from 'react';
import { useMemo } from 'react';

import type { BoardScope } from './logic/state';
import { BoardUiProvider } from './components/BoardContext';
import { BoardLoad, ListBoard } from './components/BoardViews';
import { PlanStrip } from './components/Toolbar';
import { useBoardPage, useLocalSelection } from './useBoardPage';

/**
 * One project's task board, for the project page's right-hand column (the approved design is the
 * board column of docs/mockups/project-page.html). A project's board lives on its project page;
 * /board has no project switch and is only the global board. This one shows the cards waiting on the
 * owner, each of the project's plans with its cards done out of those not cancelled (none when it has
 * no plans), the group chips, one group's cards at a time, a card opening as a sheet over the board, and
 * New card, which adds to this project. It is drawn this way at every width because the column is
 * narrow (about 440 px), so its cards are moved from the card, not dragged.
 *
 * It reads the project's cards (GET /board?project=<id>) and keeps them live over the socket, like
 * /board. The open card is held in the component, not the address, so it never writes into the
 * host page's URL; a link to one card goes to /board?card=<id>.
 *
 * It fills its parent's height and scrolls inside itself, so the parent must give it a height (a
 * flex or grid cell with `min-h-0`, or a fixed height). Its sheets cover the board, not the page.
 */
export const ProjectBoard = ({ projectId }: { readonly projectId: number }): ReactElement => {
  const scope = useMemo<BoardScope>(() => ({ kind: 'project', projectId }), [projectId]);
  const model = useBoardPage(scope, useLocalSelection(), true);
  return (
    <BoardUiProvider value={model.ui}>
      <div className="relative flex h-full min-h-0 flex-col bg-bg">
        <BoardLoad model={model}>
          <ListBoard model={model} column strip={<PlanStrip data={model.data} />} />
        </BoardLoad>
      </div>
    </BoardUiProvider>
  );
};
