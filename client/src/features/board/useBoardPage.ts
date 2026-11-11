import type { TaskStatus, TaskView } from '@shared/validation/Board';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';

import { isWaiting } from '@/lib/cards';
import { describeFailure } from '@/lib/failure';

import { useAgents, useProjects } from '../library/api/queries';
import type { Agent, Project } from '../library/api/types';
import { useBoard, useDependencyGate } from './api/queries';
import { useBoardSocket } from './api/useBoardSocket';
import type { BoardData, BoardUi } from './components/BoardContext';
import type { PanelIntent } from './components/CardPanel';
import type { Chain, GroupKey, Lane } from './logic/model';
import { chainOf, groupOf, indexOf, lanesOf } from './logic/model';
import type { BoardScope } from './logic/state';
import type { CardDrafts } from './useCardDrafts';
import { useCardDrafts } from './useCardDrafts';

export interface LaneView {
  readonly lane: Lane;
  readonly title: string | null;
  readonly noProject: boolean;
}

/** Which card is open, and whether the closed list is: the address on /board, local state elsewhere. */
export interface CardSelection {
  readonly cardId: number | null;
  readonly closedOpen: boolean;
  /** Changes the parts named; a part left out keeps its value. */
  readonly show: (change: { readonly card?: number | null; readonly closed?: boolean }) => void;
}

export interface BoardPageModel {
  /** The global board (`all`) or one project's (`project`). */
  readonly scope: BoardScope;
  /** One group at a time with the card in a sheet, rather than six columns with a side panel. */
  readonly list: boolean;
  readonly loading: boolean;
  readonly failure: string | null;
  readonly projects: ReadonlyArray<Project>;
  readonly agents: ReadonlyArray<Agent>;
  readonly data: BoardData;
  /** Cards after the agent filter. */
  readonly visible: ReadonlyArray<TaskView>;
  readonly lanes: ReadonlyArray<LaneView>;
  readonly selected: TaskView | null;
  readonly closedOpen: boolean;
  readonly waitingCount: number;
  readonly agentId: number | null;
  readonly linksMode: 'all' | 'sel';
  readonly compose: 'backlog' | 'queued' | null;
  readonly groupKey: GroupKey;
  readonly newCardOpen: boolean;
  readonly filterOpen: boolean;
  readonly intent: { readonly key: string; readonly intent: PanelIntent | null };
  readonly ui: BoardUi;
  /** What was typed on each card and not sent, kept while another card is open. */
  readonly drafts: CardDrafts;
  readonly chain: Chain | null;
  /** The project a new card gets; null on the global board, where the composer asks. */
  readonly newCardProject: number | null;
  readonly open: (id: number) => void;
  readonly close: () => void;
  readonly openClosed: () => void;
  readonly setAgentId: (id: number | null) => void;
  readonly setLinksMode: (mode: 'all' | 'sel') => void;
  readonly setCompose: (group: 'backlog' | 'queued' | null) => void;
  readonly setGroupKey: (key: GroupKey) => void;
  readonly setNewCardOpen: (open: boolean) => void;
  readonly setFilterOpen: (open: boolean) => void;
  readonly dropTo: (status: TaskStatus) => void;
  readonly created: (id: number) => void;
}

/** The open card and the closed list in the address (`?card=<id>`, `?closed=1`), so a link opens a card. */
export const useAddressSelection = (): CardSelection => {
  const [params, setParams] = useSearchParams();
  const card = Number(params.get('card'));
  return {
    cardId: Number.isInteger(card) && card > 0 ? card : null,
    closedOpen: params.get('closed') === '1',
    show: (change) =>
      setParams(
        (held) => {
          const next = new URLSearchParams(held);
          if (change.card !== undefined) {
            if (change.card === null) {
              next.delete('card');
            } else {
              next.set('card', String(change.card));
            }
          }
          if (change.closed !== undefined) {
            if (change.closed) {
              next.set('closed', '1');
            } else {
              next.delete('closed');
            }
          }
          return next;
        },
        { replace: true },
      ),
  };
};

/**
 * The open card and the closed list held in the component, for a board embedded in another page:
 * that page owns its address, and a board writing `?card=` into it would collide with its own.
 */
export const useLocalSelection = (): CardSelection => {
  const [held, setHeld] = useState<{ cardId: number | null; closedOpen: boolean }>({
    cardId: null,
    closedOpen: false,
  });
  return {
    ...held,
    show: (change) =>
      setHeld((prev) => ({
        cardId: change.card === undefined ? prev.cardId : change.card,
        closedOpen: change.closed ?? prev.closedOpen,
      })),
  };
};

const laneViews = (
  scope: BoardScope,
  visible: ReadonlyArray<TaskView>,
  projects: ReadonlyArray<Project>,
): Array<LaneView> => {
  if (scope.kind !== 'all') {
    return [{ lane: { projectId: null, cards: [...visible] }, title: null, noProject: false }];
  }
  return lanesOf(
    visible,
    projects.map((project) => project.id),
  ).map((lane) => ({
    lane,
    title:
      lane.projectId === null
        ? 'No project'
        : (projects.find((project) => project.id === lane.projectId)?.name ??
          `Project ${lane.projectId}`),
    noProject: lane.projectId === null,
  }));
};

/**
 * Everything a board reads and does: its cards, kept live over the socket, the filters and what is
 * open. The global board at /board and one project's board on the project page both run on it;
 * `scope` says which cards, `selection` where the open card is kept, and `list` whether the board is
 * drawn one group at a time (a phone, or a narrow column), where cards are not dragged. `only`
 * narrows the cards drawn to those ids (a project page's picked plan); the chain between cards and
 * the open card still read the whole board.
 */
export const useBoardPage = (
  scope: BoardScope,
  selection: CardSelection,
  list: boolean,
  only: ReadonlySet<number> | null = null,
): BoardPageModel => {
  useBoardSocket();
  const projectsQuery = useProjects();
  const agentsQuery = useAgents();
  const gate = useDependencyGate();
  const drafts = useCardDrafts();
  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const board = useBoard(scope);

  const [agentId, setAgentId] = useState<number | null>(null);
  const [linksMode, setLinksMode] = useState<'all' | 'sel'>('all');
  const [compose, setCompose] = useState<'backlog' | 'queued' | null>(null);
  const [groupKey, setGroupKey] = useState<GroupKey>('doing');
  const [newCardOpen, setNewCardOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [freshId, setFreshId] = useState<number | null>(null);
  const [intent, setIntent] = useState<{ key: string; intent: PanelIntent | null }>({
    key: 'none',
    intent: null,
  });

  const tasks = board.data?.tasks;
  const data = useMemo<BoardData>(
    () => ({
      tasks: tasks ?? [],
      cards: indexOf(tasks ?? []),
      todos: board.data?.todos ?? [],
      plans: board.data?.plans ?? [],
      gate,
    }),
    [tasks, board.data?.todos, board.data?.plans, gate],
  );
  const visible = useMemo(
    () =>
      data.tasks.filter(
        (task) =>
          (agentId === null || task.assignedAgentId === agentId) &&
          (only === null || only.has(task.id)),
      ),
    [data.tasks, agentId, only],
  );
  const selected = selection.cardId === null ? null : (data.cards.get(selection.cardId) ?? null);
  const chain = useMemo(() => {
    const found = selected === null ? null : chainOf(selected.id, data.tasks);
    return found !== null && found.up.size + found.down.size > 0 ? found : null;
  }, [selected, data.tasks]);

  useEffect(() => {
    if (freshId === null) {
      return undefined;
    }
    const timer = setTimeout(() => setFreshId(null), 1_500);
    return (): void => clearTimeout(timer);
  }, [freshId]);

  const open = (id: number): void => {
    const card = data.cards.get(id);
    setIntent({ key: `open:${id}`, intent: null });
    if (card !== undefined) {
      setGroupKey(groupOf(card.status).key);
    }
    setNewCardOpen(false);
    selection.show({ card: id, closed: false });
  };

  const model: Omit<BoardPageModel, 'ui'> = {
    drafts,
    scope,
    list,
    loading: board.isPending,
    failure:
      board.data === undefined && board.error !== null
        ? describeFailure(board.error).message
        : null,
    projects,
    agents: agentsQuery.data ?? [],
    data,
    visible,
    lanes: laneViews(scope, visible, projects),
    selected,
    closedOpen: selection.closedOpen,
    waitingCount: data.tasks.filter(isWaiting).length,
    agentId,
    linksMode,
    compose,
    groupKey,
    newCardOpen,
    filterOpen,
    intent,
    chain,
    newCardProject: scope.kind === 'project' ? scope.projectId : null,
    open,
    close: () => selection.show({ card: null, closed: false }),
    openClosed: () => selection.show({ closed: true }),
    setAgentId,
    setLinksMode,
    setCompose,
    setGroupKey,
    setNewCardOpen,
    setFilterOpen,
    dropTo: (status) => {
      const card = draggingId === null ? undefined : data.cards.get(draggingId);
      setDraggingId(null);
      if (card === undefined || card.status === status) {
        return;
      }
      const asked: PanelIntent =
        status === 'blocked' || status === 'parked'
          ? { kind: 'form', form: status }
          : { kind: 'move', to: status };
      setIntent({ key: `drop:${card.id}:${Date.now()}`, intent: asked });
      setFreshId(card.id);
      setNewCardOpen(false);
      selection.show({ card: card.id, closed: false });
    },
    created: (id) => {
      setCompose(null);
      setNewCardOpen(false);
      setFreshId(id);
      open(id);
    },
  };
  return {
    ...model,
    ui: {
      data,
      selectedId: selected?.id ?? null,
      chain,
      freshId,
      draggingId,
      canDrag: !list,
      onOpen: open,
      onDragStart: setDraggingId,
      onDragEnd: () => setDraggingId(null),
    },
  };
};
