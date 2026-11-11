import type {
  BoardPlanView,
  DependencyGate,
  TaskTodoView,
  TaskView,
} from '@shared/validation/Board';
import type { ReactElement, ReactNode } from 'react';
import { createContext, useContext } from 'react';

import type { CardIndex, Chain } from '../logic/model';
import { stepsOf } from '../logic/model';
import type { ChainRole } from './Card';
import { Card } from './Card';

/** What the board holds, read by every card and panel section under the page. */
export interface BoardData {
  readonly tasks: ReadonlyArray<TaskView>;
  readonly cards: CardIndex;
  readonly todos: ReadonlyArray<TaskTodoView>;
  readonly plans: ReadonlyArray<BoardPlanView>;
  readonly gate: DependencyGate;
}

/** How the user is looking at it: which card is open, its chain, which one just changed, and the drag in hand. */
export interface BoardUi {
  readonly data: BoardData;
  readonly selectedId: number | null;
  /** The open card's chain; null when it has none, so no card is dimmed. */
  readonly chain: Chain | null;
  readonly freshId: number | null;
  readonly draggingId: number | null;
  readonly canDrag: boolean;
  readonly onOpen: (id: number) => void;
  readonly onDragStart: (id: number) => void;
  readonly onDragEnd: () => void;
  /**
   * What the open card's panel shows under its head, such as a link to the session working the
   * card; a board that has nothing to add leaves it out.
   */
  readonly sessionLink?: (task: TaskView) => ReactNode;
}

const BoardUiContext = createContext<BoardUi | null>(null);

export const BoardUiProvider = ({
  value,
  children,
}: {
  readonly value: BoardUi;
  readonly children: ReactNode;
}): ReactElement => <BoardUiContext.Provider value={value}>{children}</BoardUiContext.Provider>;

export const useBoardUi = (): BoardUi => {
  const ui = useContext(BoardUiContext);
  if (ui === null) {
    throw new Error('useBoardUi needs a BoardUiProvider above it');
  }
  return ui;
};

const roleOf = (ui: BoardUi, id: number): ChainRole => {
  const { chain, selectedId } = ui;
  if (chain === null || selectedId === null) {
    return null;
  }
  if (id === selectedId) {
    return 'self';
  }
  if (chain.up.has(id)) {
    return 'up';
  }
  return chain.down.has(id) ? 'down' : 'dim';
};

/** A card as the board draws it, with everything but the card itself taken from the page. */
export const BoardCard = ({ task }: { readonly task: TaskView }): ReactElement => {
  const ui = useBoardUi();
  const { data } = ui;
  const planTitle = data.plans.find((plan) => plan.id === task.planId)?.title ?? null;
  return (
    <Card
      task={task}
      tasks={data.tasks}
      cards={data.cards}
      steps={stepsOf(task.id, data.todos)}
      gate={data.gate}
      planTitle={planTitle}
      selected={ui.selectedId === task.id}
      chain={roleOf(ui, task.id)}
      fresh={ui.freshId === task.id}
      draggable={ui.canDrag}
      onOpen={ui.onOpen}
      onDragStart={ui.onDragStart}
      onDragEnd={ui.onDragEnd}
    />
  );
};
