import type { TaskView } from '@shared/validation/Board';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useEffect, useMemo, useRef } from 'react';

import type { BoardScope } from './logic/state';
import { BoardUiProvider } from './components/BoardContext';
import { BoardLoad, ColumnsBoard, ListBoard, PanelBody } from './components/BoardViews';
import type { BoardPageModel } from './useBoardPage';
import { useBoardPage, useLocalSelection } from './useBoardPage';
import { useIsPhone } from './useIsPhone';

/**
 * The open card's panel as a drawer over the right edge of the board, with the board dimmed behind
 * it. Escape or a press on the dimmed part closes it. Focus moves into it as it opens, unless a
 * field in the panel already took it.
 */
const CardDrawer = ({ model }: { readonly model: BoardPageModel }): ReactElement => {
  const drawer = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = drawer.current;
    if (element !== null && !element.contains(document.activeElement)) {
      element.focus();
    }
  }, []);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      model.close();
    }
  };
  return (
    <>
      <div aria-hidden="true" onClick={model.close} className="absolute inset-0 z-10 bg-scrim" />
      <aside
        ref={drawer}
        role="dialog"
        aria-label={model.closedOpen ? 'Closed cards' : 'Card'}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="absolute inset-y-0 right-0 z-20 w-[min(520px,100%)] min-w-0 overflow-x-hidden overflow-y-auto border-l border-line bg-surface px-[18px] py-4 shadow-float focus-visible:outline-none"
      >
        <PanelBody model={model} />
      </aside>
    </>
  );
};

/**
 * One project's task board, the middle of the project page's Overview (the approved design is
 * docs/mockups/project-overview.html). Where there is room it is the same six columns as /board,
 * full width, with the open card's panel in a drawer over it; a phone shows one group at a time and
 * the card in a bottom sheet. A project's board lives on its project page; /board has no project
 * switch and is only the global board.
 *
 * It reads the project's cards (GET /board?project=<id>) and keeps them live over the socket, like
 * /board. `only` narrows the cards drawn to those ids (the plan picked beside it). The open card is
 * held in the component, not the address, so it never writes into the host page's URL; a link to
 * one card goes to /board?card=<id>. `sessionLink` is what the open card's panel shows under its
 * head.
 *
 * It fills its parent's height and scrolls inside itself, so the parent must give it a height (a
 * flex or grid cell with `min-h-0`, or a fixed height). Its drawer and sheets cover the board, not
 * the page.
 */
export const ProjectBoard = ({
  projectId,
  only = null,
  sessionLink,
}: {
  readonly projectId: number;
  readonly only?: ReadonlySet<number> | null;
  readonly sessionLink?: (task: TaskView) => ReactNode;
}): ReactElement => {
  const phone = useIsPhone();
  const scope = useMemo<BoardScope>(() => ({ kind: 'project', projectId }), [projectId]);
  const model = useBoardPage(scope, useLocalSelection(), phone, only);
  const ui = sessionLink === undefined ? model.ui : { ...model.ui, sessionLink };
  const drawn = model.closedOpen || model.selected !== null;
  return (
    <BoardUiProvider value={ui}>
      <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-bg">
        <BoardLoad model={model}>
          {phone ? (
            <ListBoard model={model} column />
          ) : (
            <>
              {/* under about 720 px the six columns scroll sideways rather than squeeze */}
              <div className="flex min-h-0 flex-1 overflow-x-auto">
                <div className="flex min-h-0 min-w-[720px] flex-1 flex-col">
                  <ColumnsBoard model={model} />
                </div>
              </div>
              {drawn ? <CardDrawer model={model} /> : null}
            </>
          )}
        </BoardLoad>
      </div>
    </BoardUiProvider>
  );
};
