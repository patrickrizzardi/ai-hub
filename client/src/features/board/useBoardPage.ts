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
import { useIsPhone } from './useIsPhone';

export interface LaneView {
  readonly lane: Lane;
  readonly title: string | null;
  readonly noProject: boolean;
}

export interface BoardPageModel {
  readonly scope: BoardScope | null;
  readonly phone: boolean;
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
  readonly setScope: (next: 'project' | 'all', projectId?: number) => void;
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

/** Which board the address asks for: the global one, one project's, or (by default) the first project's. */
const scopeFromParams = (
  params: URLSearchParams,
  projects: ReadonlyArray<Project> | undefined,
  projectsFailed: boolean,
): BoardScope | null => {
  const project = Number(params.get('project'));
  if (params.get('scope') === 'all') {
    return { kind: 'all' };
  }
  if (Number.isInteger(project) && project > 0) {
    return { kind: 'project', projectId: project };
  }
  // a link to one card (from the Inbox) may point into any project: the global board holds them all
  if (params.get('card') !== null || projectsFailed) {
    return { kind: 'all' };
  }
  const first = projects?.[0];
  if (projects === undefined) {
    return null;
  }
  return first === undefined ? { kind: 'all' } : { kind: 'project', projectId: first.id };
};

const laneViews = (
  scope: BoardScope | null,
  visible: ReadonlyArray<TaskView>,
  projects: ReadonlyArray<Project>,
): Array<LaneView> => {
  if (scope?.kind !== 'all') {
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

/** Everything the board page reads and does: the address, the board, the filters and what is open. */
export const useBoardPage = (): BoardPageModel => {
  useBoardSocket();
  const [params, setParams] = useSearchParams();
  const projectsQuery = useProjects();
  const agentsQuery = useAgents();
  const gate = useDependencyGate();
  const phone = useIsPhone();
  const drafts = useCardDrafts();
  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const scope = scopeFromParams(params, projectsQuery.data, projectsQuery.isError);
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
      agentId === null ? data.tasks : data.tasks.filter((task) => task.assignedAgentId === agentId),
    [data.tasks, agentId],
  );
  const cardParam = Number(params.get('card'));
  const selected = data.cards.get(cardParam) ?? null;
  const closedOpen = params.get('closed') === '1';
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

  const edit = (change: Record<string, string | null>, replace = true): void =>
    setParams(
      (held) => {
        const next = new URLSearchParams(held);
        for (const [key, value] of Object.entries(change)) {
          if (value === null) {
            next.delete(key);
          } else {
            next.set(key, value);
          }
        }
        return next;
      },
      { replace },
    );

  // opening a card writes the board it is on into the address, so a default never changes under it
  const scopeParams = (): Record<string, string | null> =>
    scope?.kind === 'project'
      ? { project: String(scope.projectId), scope: null }
      : { scope: 'all', project: null };

  const open = (id: number): void => {
    const card = data.cards.get(id);
    setIntent({ key: `open:${id}`, intent: null });
    if (card !== undefined) {
      setGroupKey(groupOf(card.status).key);
    }
    setNewCardOpen(false);
    edit({ card: String(id), closed: null, ...scopeParams() });
  };

  const model: Omit<BoardPageModel, 'ui'> = {
    drafts,
    scope,
    phone,
    loading: scope === null || board.isPending,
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
    closedOpen,
    waitingCount: data.tasks.filter(isWaiting).length,
    agentId,
    linksMode,
    compose,
    groupKey,
    newCardOpen,
    filterOpen,
    intent,
    chain,
    setScope: (next, projectId) =>
      edit(
        next === 'all'
          ? { scope: 'all', project: null }
          : { scope: null, project: String(projectId ?? projects[0]?.id ?? '') },
        false,
      ),
    open,
    close: () => edit({ card: null, closed: null }),
    openClosed: () => edit({ closed: '1' }),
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
      edit({ card: String(card.id), closed: null, ...scopeParams() });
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
      canDrag: !phone,
      onOpen: open,
      onDragStart: setDraggingId,
      onDragEnd: () => setDraggingId(null),
    },
  };
};
