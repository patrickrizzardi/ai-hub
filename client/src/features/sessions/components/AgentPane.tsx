import type { KeyboardEvent, PointerEvent, ReactElement, RefObject } from 'react';
import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { AgentTree } from '@/components/ui/AgentTree';
import { Badge } from '@/components/ui/Badge';
import { PanelHeader } from '@/components/ui/Panel';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { clamp } from '@/lib/clamp';
import { useNow } from '@/lib/clock';

import type { SessionTreeEntry, SessionView } from '../api/types';
import type { QueuedItem } from '../logic/live';
import type { AgentFilter } from '../logic/filterTree';
import { filterTree, hasMatch, readFilter, visibleNodes, writeFilter } from '../logic/filterTree';
import type { LiveStore } from '../logic/liveStore';
import { useAgentControl } from '../../agentControls/api/agentControls';
import { useControlNames } from '../../agentControls/api/useControlNames';
import { useAgentVerbDialog } from '../../agentControls/components/AgentVerbDialog';
import { RowVerbs } from '../../agentControls/components/RowVerbs';
import { usePauseAll } from '../../pauseAll/api/pauseAll';
import { PaneRunBadges } from '../../pauseAll/components/PaneRunBadges';
import { rowPauseOf } from '../../pauseAll/logic/pauseView';
import { useHandingOffSinceOf } from '../handOffState';
import { useObserverPanel } from '../useObserverPanel';
import { treeNodes } from '../logic/present';
import { AgentSessionPane } from './AgentSessionPane';
import { ObserverPane } from './ObserverPane';
import { HiddenWatchedLine, ObserverLookingBadge, ObserverStrip } from './ObserverStrip';

interface AgentPaneProps {
  /** The session the page is open on: the tree's root. */
  readonly root: SessionView;
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly agentName: (session: SessionView) => string;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
  /** Sends `text` to the session; false when it could not be sent, so the draft stays. */
  readonly onSend: (sessionId: string, text: string) => boolean;
  readonly onForceSend: (sessionId: string, item: QueuedItem) => void;
  readonly phone?: boolean;
}

/** The tree's share of the pane: half by default, and never so small either half disappears. */
const splitDefault = 50;
const splitMin = 15;
const splitMax = 85;
/** What one arrow-key press on the grip moves, in percent. */
const splitKeyStep = 5;

/**
 * The bar between the tree and the selected agent's work: drag it, or focus it and press the up
 * and down arrows, to give one half more of the pane.
 */
const SplitGrip = ({
  split,
  onSplit,
  container,
}: {
  readonly split: number;
  readonly onSplit: (split: number) => void;
  readonly container: RefObject<HTMLDivElement | null>;
}): ReactElement => {
  const dragging = useRef(false);
  const resizeTo = (next: number): void => onSplit(clamp(next, splitMin, splitMax));
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const box = container.current?.getBoundingClientRect();
    if (dragging.current && box !== undefined && box.height > 0) {
      resizeTo(((event.clientY - box.top) / box.height) * 100);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      resizeTo(split + (event.key === 'ArrowDown' ? splitKeyStep : -splitKeyStep));
    }
  };
  const stop = (): void => {
    dragging.current = false;
  };
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the agent tree"
      aria-valuenow={Math.round(split)}
      aria-valuemin={splitMin}
      aria-valuemax={splitMax}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      className="group grid h-2.5 flex-none cursor-ns-resize touch-none place-items-center border-y border-line"
    >
      <span className="h-[3px] w-8 rounded-chip bg-line-solid group-hover:bg-faint" />
    </div>
  );
};

const filterSegments: ReadonlyArray<{
  readonly value: AgentFilter;
  readonly label: string;
  readonly tip?: string;
}> = [
  { value: 'all', label: 'All' },
  {
    value: 'running',
    label: 'Running',
    tip: 'Not settled yet: working, waiting for an answer or approval, pausing or paused.',
  },
  {
    value: 'done',
    label: 'Done',
    tip: 'No longer working: finished, failed, stopped, interrupted or stalled.',
  },
];

const emptyFilterLines = {
  running: 'Nothing is running. Choose All to see every agent.',
  done: 'Nothing has finished yet. Choose All to see every agent.',
} as const;

const PaneStrip = ({
  observer,
  now,
  onSelect,
  onResume,
}: {
  readonly observer: ReturnType<typeof useObserverPanel>;
  readonly now: number;
  readonly onSelect: (id: string) => void;
  readonly onResume: (sessionId: string) => void;
}): ReactElement | null =>
  observer.showStrip ? (
    <ObserverStrip
      observers={observer.observers}
      namesOf={observer.namesOf}
      now={now}
      finished={observer.finished}
      selectedSessionId={observer.open?.sessionId ?? null}
      markingSessionId={observer.marking?.sessionId ?? null}
      markedBelow={observer.markedBelow}
      onSelect={onSelect}
      onPreview={observer.preview}
      onResume={onResume}
    />
  ) : null;

/**
 * The right pane, split in two by a grip: the dispatch tree on top, and below it the selected
 * agent's work (its stream folded to one line per event) with that agent's own message box with
 * Pause and Stop at the foot. The halves start even.
 */
export const AgentPane = ({
  root,
  tree,
  store,
  agentName,
  selectedId,
  onSelect,
  onSend,
  onForceSend,
  phone = false,
}: AgentPaneProps): ReactElement => {
  const [, setParams] = useSearchParams();
  const now = useNow();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [split, setSplit] = useState(splitDefault);
  const [filter, setFilter] = useState<AgentFilter>(readFilter);
  const halves = useRef<HTMLDivElement>(null);
  const [first] = tree;
  const selected = tree.find((entry) => entry.id === selectedId) ?? first;
  const handingOffSince = useHandingOffSinceOf();
  const { data: pauseAll } = usePauseAll();
  const names = useControlNames();
  const resume = useAgentControl('resume');
  const rowDialog = useAgentVerbDialog();
  const roles = filterTree(tree, filter);
  const observer = useObserverPanel({
    tree,
    selectedId,
    filter,
    roles,
    rows: visibleNodes(
      treeNodes(tree, now, agentName, {
        liveOf: (id) => store.get()[id],
        handingOffSince,
        pauseOf: (id) => rowPauseOf(pauseAll, id),
        agentLabel: names.agentLabel,
      }),
      roles,
    ),
  });
  if (selected === undefined) {
    return <></>;
  }

  const openObserver = observer.open;
  const asking = tree.filter((entry) => entry.asking).length;
  const draft = drafts[selected.id] ?? '';
  const filterBar = (
    <div className="px-4 pb-2">
      <SegmentedControl
        aria-label="Show agents"
        look="segments"
        segments={filterSegments}
        value={filter}
        onValueChange={(next) => {
          setFilter(next);
          writeFilter(next);
        }}
      />
    </div>
  );
  const strip = (
    <PaneStrip
      observer={observer}
      now={now}
      onSelect={onSelect}
      onResume={(sessionId) => resume.mutate({ sessionId })}
    />
  );
  const treeBody = (
    <>
      <AgentTree
        nodes={observer.nodes}
        selectedId={observer.open === undefined ? selected.id : ''}
        onSelect={onSelect}
        onResume={(id) => resume.mutate({ sessionId: id })}
        controlsOf={(node) => {
          const entry = tree.find((candidate) => candidate.id === node.id);
          return entry === undefined ? null : (
            <RowVerbs
              session={entry}
              active={entry.state !== 'idle' || (store.get()[entry.id]?.open ?? false)}
              onOpen={rowDialog.open}
            />
          );
        }}
      />
      {observer.hiddenWatched === 0 ? null : (
        <HiddenWatchedLine
          count={observer.hiddenWatched}
          filterLabel={filterSegments.find((segment) => segment.value === filter)?.label ?? ''}
          onShowAll={() => {
            setFilter('all');
            writeFilter('all');
          }}
        />
      )}
      {filter !== 'all' && !hasMatch(roles) ? (
        <p className="px-4 py-3 text-ui text-dim">{emptyFilterLines[filter]}</p>
      ) : null}
    </>
  );

  if (phone && openObserver === undefined) {
    return (
      <>
        {rowDialog.dialog}
        {selected.id === root.id ? (
          <>
            {filterBar}
            {strip}
            <div className="relative min-h-0 flex-1 overflow-auto">{treeBody}</div>
          </>
        ) : (
          <AgentSessionPane
            phone
            selected={selected}
            root={root}
            tree={tree}
            store={store}
            agentName={agentName}
            onSelectAgent={onSelect}
            onOpenFull={(id) => setParams({ id })}
            draft={draft}
            onDraftChange={(next) => setDrafts({ ...drafts, [selected.id]: next })}
            onSend={() => {
              if (onSend(selected.id, draft)) {
                setDrafts({ ...drafts, [selected.id]: '' });
              }
            }}
            onForceSend={onForceSend}
          />
        )}
      </>
    );
  }

  return (
    <>
      {rowDialog.dialog}
      <PanelHeader
        title="Agents"
        action={
          <span className="flex gap-1.5">
            <PaneRunBadges treeSessionIds={tree.map((entry) => entry.id)} state={pauseAll} />
            {asking > 0 ? <Badge tone="warn">{asking} waiting for an answer</Badge> : null}
            {observer.lookingText === null ? null : (
              <ObserverLookingBadge text={observer.lookingText} />
            )}
          </span>
        }
      />
      {filterBar}
      {strip}
      <div ref={halves} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-none overflow-auto" style={{ flexBasis: `${split}%` }}>
          {treeBody}
        </div>
        <SplitGrip split={split} onSplit={setSplit} container={halves} />
        {openObserver === undefined ? (
          <AgentSessionPane
            selected={selected}
            root={root}
            tree={tree}
            store={store}
            agentName={agentName}
            onSelectAgent={onSelect}
            onOpenFull={(id) => setParams({ id })}
            draft={draft}
            onDraftChange={(next) => setDrafts({ ...drafts, [selected.id]: next })}
            onSend={() => {
              if (onSend(selected.id, draft)) {
                setDrafts({ ...drafts, [selected.id]: '' });
              }
            }}
            onForceSend={onForceSend}
          />
        ) : (
          <ObserverPane
            observer={openObserver}
            root={root}
            tree={tree}
            store={store}
            agentName={agentName}
            onSelectAgent={onSelect}
            onOpenFull={(id) => setParams({ id })}
            draft={drafts[openObserver.sessionId] ?? ''}
            onDraftChange={(next) => setDrafts({ ...drafts, [openObserver.sessionId]: next })}
            onSend={(id) => {
              if (onSend(id, drafts[id] ?? '')) {
                setDrafts({ ...drafts, [id]: '' });
              }
            }}
            onForceSend={onForceSend}
          />
        )}
      </div>
    </>
  );
};
