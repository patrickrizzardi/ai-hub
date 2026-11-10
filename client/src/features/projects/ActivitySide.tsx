import type { ReactElement, RefObject } from 'react';
import { useRef, useState } from 'react';

import type { AgentNode } from '@/components/ui/AgentTree';
import { AgentTree } from '@/components/ui/AgentTree';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { FilterChip } from '@/components/ui/FilterChip';
import { SearchBox } from '@/components/ui/SearchBox';
import { Splitter, useStoredSize } from '@/components/ui/Splitter';
import { Tooltip } from '@/components/ui/Tooltip';
import { stateTones } from '@/features/org/running/RunningSide';
import { LEAD_TIP, stateInfo } from '@/features/org/running/runStates';
import type { RunState } from '@/features/org/running/sessionTrees';
import { orderByActivity } from '@/features/org/running/sessionTrees';
import type { Running, RunningSession } from '@/features/org/running/useRunning';
import { PauseControls } from '@/features/sessions/components/PauseControls';
import { SessionStream } from '@/features/sessions/components/SessionStream';
import type { SessionTreeEntry, SessionView } from '@/features/sessions/api/types';
import type { LiveStore } from '@/features/sessions/logic/liveStore';
import { useLiveSession } from '@/features/sessions/logic/liveStore';
import { clockOf, contextLabel, contextOf, treeNodes } from '@/features/sessions/logic/present';
import type { SessionActions } from '@/features/sessions/useSessionActions';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { formatUsdMicros } from '@/lib/duration';
import type { SplitLimits } from '@/lib/splitter';
import { clampSplit } from '@/lib/splitter';
import { useElementSize } from '@/lib/useElementSize';

import { matchesSearch } from '../library/logic/libraryLists';
import type { CentreSelection } from './LeadChat';
import { OpenInSessions, SessionCrumb } from './LeadChat';

type ActivityChip = 'all' | 'need' | 'run' | 'wait';

const chips: ReadonlyArray<{
  readonly value: ActivityChip;
  readonly label: string;
  readonly tip?: string;
  readonly states: ReadonlySet<RunState> | null;
}> = [
  { value: 'all', label: 'All', states: null },
  {
    value: 'need',
    label: 'Needs you',
    tip: 'Waiting for your answer, or stalled',
    states: new Set<RunState>(['need', 'stall']),
  },
  {
    value: 'run',
    label: 'Working',
    tip: 'Cyan: the session is working now',
    states: new Set<RunState>(['run']),
  },
  {
    value: 'wait',
    label: 'Waiting',
    tip: 'Waiting on another agent, not on you',
    states: new Set<RunState>(['wait']),
  },
];

/**
 * Every session of the project's trees as dispatch-tree rows, each tree's lead first: the trees
 * with running work on top and finished ones below, and inside a tree the busy branches before
 * the finished ones, every session still right after its dispatcher (orderByActivity).
 */
const activityRows = (running: Running, store: LiveStore, now: number): Array<AgentNode> =>
  orderByActivity(
    running.trees.map((tree) =>
      tree.nodes.map((node) => running.sessions.get(node.session.id)?.session ?? node.session),
    ),
  ).flatMap((tree) =>
    treeNodes(
      tree,
      now,
      (session) => running.sessions.get(session.id)?.agentName ?? 'agent',
      (id) => store.get()[id],
    ),
  );

/** What the selected session is and has cost, on one line under its crumb. */
const Meta = ({
  node,
  session,
  model,
  store,
}: {
  readonly node: RunningSession;
  readonly session: SessionView;
  readonly model: string | null;
  readonly store: LiveStore;
}): ReactElement => {
  const now = useNow();
  const live = useLiveSession(store, session.id);
  const context = contextOf(session, live);
  const clock = clockOf(session, now);
  return (
    <div className="flex flex-none flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 pb-3 font-mono text-small text-dim">
      <span className="flex flex-wrap gap-1.5 font-sans">
        <Badge tone={stateTones[node.state]}>{stateInfo[node.state].label}</Badge>
        {model === null ? null : <Badge mono>{model}</Badge>}
        {node.lead ? (
          <Tooltip content={LEAD_TIP}>
            <Badge tabIndex={0}>Project lead</Badge>
          </Tooltip>
        ) : null}
      </span>
      {clock === '' ? null : <span>{clock}</span>}
      {node.ownCostMicros === null ? null : (
        <span>
          cost <b className="font-medium text-fg">{formatUsdMicros(node.ownCostMicros)}</b>
        </span>
      )}
      {context === null ? null : (
        <span>
          context <b className="font-medium text-fg">{contextLabel(context)}</b>
        </span>
      )}
    </div>
  );
};

/**
 * The foot under the selected session's stream. The chat beside the list is where it takes
 * messages, so this keeps only its Pause and Stop, or says it has finished.
 */
const Foot = ({
  node,
  session,
  store,
  actions,
}: {
  readonly node: RunningSession;
  readonly session: SessionView;
  readonly store: LiveStore;
  readonly actions: SessionActions;
}): ReactElement => {
  const live = useLiveSession(store, session.id);
  const active = session.state !== 'idle' || live.open;
  const holds = active || session.pause !== 'none';
  return (
    <div className="grid flex-none gap-2 border-t border-line px-3 pt-2.5 pb-3">
      <span className="text-label leading-[1.4] text-dim">
        {holds
          ? `${node.agentName} takes its messages in the chat beside this list.`
          : `${node.agentName} has finished. Open it in Sessions to read it in full.`}
      </span>
      {holds ? (
        <div className="flex items-center gap-1.5">
          <PauseControls
            session={session}
            active={active}
            onPause={() => actions.pause(session.id)}
            onResume={() => actions.resume(session.id)}
            size="sm"
          />
          {actions.busy(session.id) ? (
            <Button variant="danger" size="sm" onClick={() => actions.stop(session.id)}>
              Stop
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

/** The agent list's floor: about three rows of the tree. */
const listMin = 150;
/**
 * What the list always leaves below it: the bar itself, the crumb, the meta line and the foot
 * (about 150 px together), and about four lines of the stream.
 */
const streamFloor = 230;
/** The list's default ceiling, as a share of the column, until this viewer drags the bar. */
const listShare = 0.45;
/** Where this viewer's agent list height is kept. */
const listKey = 'hub.projects.activityListHeight';

/**
 * The agent list's height: content-sized up to 45% of the column until this viewer drags the bar
 * under it, then the height they chose. Both are held between about three rows and what leaves the
 * stream and its foot in view, so a short column never pushes the foot out of sight. A shorter
 * window re-clamps it; a double-click on the bar returns to the default.
 */
const useListHeight = (): {
  readonly aside: RefObject<HTMLElement | null>;
  readonly top: RefObject<HTMLDivElement | null>;
  readonly list: RefObject<HTMLDivElement | null>;
  readonly chosen: number | null;
  /** The default's ceiling in pixels; null before the column is measured (and in a test). */
  readonly ceiling: number | null;
  readonly size: number;
  readonly limits: SplitLimits;
  readonly onSizeChange: (size: number | null) => void;
} => {
  const aside = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const column = useElementSize(aside);
  const controls = useElementSize(top);
  const shown = useElementSize(list);
  const [stored, setStored] = useStoredSize(listKey);
  const limits = { min: listMin, max: Math.round(column.height - controls.height - streamFloor) };
  const chosen = stored === null ? null : clampSplit(stored, limits);
  const ceiling = column.height > 0 ? clampSplit(column.height * listShare, limits) : null;
  return {
    aside,
    top,
    list,
    chosen,
    ceiling,
    size: chosen ?? clampSplit(shown.height, limits),
    limits,
    onSizeChange: setStored,
  };
};

/** The list's height as chosen, or its content-sized default under the ceiling. */
const listStyle = (
  chosen: number | null,
  ceiling: number | null,
): { height: number } | { maxHeight: number } | undefined => {
  if (chosen !== null) {
    return { height: chosen };
  }
  return ceiling === null ? undefined : { maxHeight: ceiling };
};

interface ActivitySideProps {
  readonly running: Running;
  readonly selected: CentreSelection | null;
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly actions: SessionActions;
  readonly agentName: (session: SessionView) => string;
  readonly onSelect: (id: string) => void;
  readonly className?: string;
}

/**
 * The Activity list beside the lead chat: the project's live dispatch tree, searchable and
 * filtered by what each session is doing, then the selected session's stream with its Pause and
 * Stop. Selecting a row selects that session on the chart and in the chat too.
 */
export const ActivitySide = ({
  running,
  selected,
  tree,
  store,
  actions,
  agentName,
  onSelect,
  className,
}: ActivitySideProps): ReactElement => {
  const now = useNow();
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<ActivityChip>('all');
  const rows = activityRows(running, store, now);
  const stateOf = (id: string): RunState => running.sessions.get(id)?.state ?? 'idle';
  const count = (states: ReadonlySet<RunState> | null): number =>
    states === null ? rows.length : rows.filter((row) => states.has(stateOf(row.id))).length;
  const states = chips.find((candidate) => candidate.value === chip)?.states ?? null;
  const shown = rows.filter(
    (row) =>
      (states === null || states.has(stateOf(row.id))) &&
      matchesSearch(search, row.name, row.task, row.step),
  );
  const listHeight = useListHeight();
  return (
    <aside
      ref={listHeight.aside}
      aria-label="Activity"
      className={cx('min-h-0 flex-col border-t border-l border-line-solid bg-rail', className)}
    >
      <div ref={listHeight.top} className="flex-none">
        <div className="flex border-b border-line px-3.5">
          <h2 className="m-0 -mb-px flex items-center gap-1.5 border-b-2 border-acc bg-hover px-2.5 pt-3 pb-[11px] text-ui leading-none font-medium text-fg">
            Activity
            <span className="rounded-chip bg-bg px-1.5 py-0.5 font-mono text-micro leading-none font-medium text-dim">
              {rows.length}
            </span>
          </h2>
        </div>
        <div className="grid gap-2 px-3 pt-2.5 pb-1.5">
          <SearchBox
            aria-label="Search the activity tree"
            placeholder="Search the activity tree"
            value={search}
            onValueChange={setSearch}
          />
          <div className="flex flex-wrap gap-0.5">
            {chips.map((candidate) => (
              <FilterChip
                key={candidate.value}
                pressed={chip === candidate.value}
                onPressedChange={() => setChip(candidate.value)}
                count={count(candidate.states)}
                {...(candidate.tip === undefined ? {} : { tip: candidate.tip })}
              >
                {candidate.label}
              </FilterChip>
            ))}
          </div>
        </div>
      </div>
      <div
        ref={listHeight.list}
        className={cx(
          'min-h-0 flex-none overflow-auto px-1',
          listHeight.chosen === null && listHeight.ceiling === null && 'max-h-[45%]',
        )}
        style={listStyle(listHeight.chosen, listHeight.ceiling)}
      >
        {shown.length === 0 ? (
          <p className="m-0 px-3 py-3 text-label text-faint">
            {rows.length === 0
              ? 'Nothing has run in this project in the last half hour.'
              : 'No session matches. Clear the search or pick another filter.'}
          </p>
        ) : (
          <AgentTree nodes={shown} selectedId={selected?.node.id ?? ''} onSelect={onSelect} />
        )}
      </div>
      <Splitter
        aria-label="Resize the agent list"
        orientation="horizontal"
        grows="forward"
        size={listHeight.size}
        limits={listHeight.limits}
        onSizeChange={listHeight.onSizeChange}
        onReset={() => listHeight.onSizeChange(null)}
        className="border-b border-line"
      />
      {selected === null ? (
        <p className="m-0 px-4 py-4 text-label text-dim">
          Select a session in the tree to read its live stream here.
        </p>
      ) : (
        <>
          <div className="flex-none px-4 pt-3 pb-2">
            <SessionCrumb
              chain={selected.chain}
              onSelect={onSelect}
              action={<OpenInSessions id={selected.session.id}>Open in Sessions ›</OpenInSessions>}
            />
          </div>
          <Meta
            node={selected.node}
            session={selected.session}
            model={selected.model}
            store={store}
          />
          <SessionStream
            key={selected.session.id}
            session={selected.session}
            tree={tree}
            store={store}
            agentName={agentName}
            compact
            selectedAgentId=""
            onSelectAgent={onSelect}
            onForceSend={(item) => actions.forceSend(selected.session.id, item)}
          />
          <Foot node={selected.node} session={selected.session} store={store} actions={actions} />
        </>
      )}
    </aside>
  );
};
