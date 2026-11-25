import type { KeyboardEvent, PointerEvent, ReactElement, RefObject } from 'react';
import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import type { AgentNode } from '@/components/ui/AgentTree';
import { AgentTree } from '@/components/ui/AgentTree';
import { Badge } from '@/components/ui/Badge';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { Button } from '@/components/ui/Button';
import { Composer } from '@/components/ui/Composer';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { PanelHeader } from '@/components/ui/Panel';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { clamp } from '@/lib/clamp';
import { useNow } from '@/lib/clock';
import { formatUsdMicros } from '@/lib/duration';

import type { SessionTreeEntry, SessionView } from '../api/types';
import type { QueuedItem } from '../logic/live';
import type { AgentFilter } from '../logic/filterTree';
import { filterTree, hasMatch, readFilter, visibleNodes, writeFilter } from '../logic/filterTree';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import { useAgentControl } from '../../agentControls/api/agentControls';
import { useControlNames } from '../../agentControls/api/useControlNames';
import { AgentVerbs } from '../../agentControls/components/AgentVerbs';
import { useAgentVerbDialog } from '../../agentControls/components/AgentVerbDialog';
import { RowVerbs } from '../../agentControls/components/RowVerbs';
import { usePauseAll } from '../../pauseAll/api/pauseAll';
import { PaneRunBadges } from '../../pauseAll/components/PaneRunBadges';
import { rowPauseOf } from '../../pauseAll/logic/pauseView';
import { useHandingOffSinceOf, useHandOffRequest } from '../handOffState';
import { clockOf, contextLabel, contextOf, treeNodes } from '../logic/present';
import { HandOffControl, HandOffFailure } from './HandOffControl';
import { SessionStream } from './SessionStream';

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
}

/** The sessions from the page's root down to `id`, as the tree nests them. */
const pathTo = (tree: ReadonlyArray<SessionTreeEntry>, id: string): Array<SessionTreeEntry> => {
  const path: Array<SessionTreeEntry> = [];
  let at = tree.find((entry) => entry.id === id);
  while (at !== undefined) {
    path.unshift(at);
    const parent: string | null = at.parentSessionId;
    at = tree.find((entry) => entry.id === parent);
  }
  return path;
};

/** How many sessions below `id`, at any depth, have a run open: what a hand-off carries over. */
const runningBelow = (tree: ReadonlyArray<SessionTreeEntry>, id: string): number =>
  tree.filter(
    (entry) =>
      entry.id !== id &&
      entry.state !== 'idle' &&
      pathTo(tree, entry.id).some((above) => above.id === id),
  ).length;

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

const Note = ({ children }: { readonly children: string }): ReactElement => (
  <div className="flex-none border-t border-line px-3 py-3 text-ui text-dim">{children}</div>
);

/**
 * The foot of the pane: the selected agent's own message box, with that agent's Pause, Stop and Kill. The conductor
 * (the session itself) and a finished agent show a note in its place.
 */
const PaneFoot = ({
  session,
  agent,
  isRoot,
  active,
  draft,
  onDraftChange,
  onSend,
}: {
  readonly session: SessionView;
  readonly agent: string;
  readonly isRoot: boolean;
  readonly active: boolean;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly onSend: () => void;
}): ReactElement => {
  if (isRoot) {
    return <Note>This is your main chat. Message it from the box in the middle.</Note>;
  }
  // a paused agent is not finished: it keeps its box, and Resume
  if (!active && session.pause === 'none') {
    return (
      <Note>{`${agent} has finished. Its session stays open: Open full to pick it up again.`}</Note>
    );
  }
  return (
    <Composer
      variant="pane"
      label={`Message ${agent}`}
      placeholder={`Message ${agent} directly. It reaches the running turn without stopping it.`}
      value={draft}
      onValueChange={onDraftChange}
      onSend={onSend}
      actions={<AgentVerbs session={session} active={active} />}
    />
  );
};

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
}: AgentPaneProps): ReactElement => {
  const [, setParams] = useSearchParams();
  const now = useNow();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [split, setSplit] = useState(splitDefault);
  const [filter, setFilter] = useState<AgentFilter>(readFilter);
  const halves = useRef<HTMLDivElement>(null);
  const [first] = tree;
  const selected = tree.find((entry) => entry.id === selectedId) ?? first;
  const live = useLiveSession(store, selected?.id ?? null);
  const handOff = useHandOffRequest(selected ?? root);
  const handingOffSince = useHandingOffSinceOf();
  const { data: pauseAll } = usePauseAll();
  const names = useControlNames();
  const resume = useAgentControl('resume');
  const rowDialog = useAgentVerbDialog();
  if (selected === undefined) {
    return <></>;
  }

  const roles = filterTree(tree, filter);
  const nodes: ReadonlyArray<AgentNode> = visibleNodes(
    treeNodes(tree, now, agentName, {
      liveOf: (id) => store.get()[id],
      handingOffSince,
      pauseOf: (id) => rowPauseOf(pauseAll, id),
      agentLabel: names.agentLabel,
    }),
    roles,
  );
  const running = tree.filter((entry) => entry.state !== 'idle' && !entry.asking).length;
  const asking = tree.filter((entry) => entry.asking).length;
  const isRoot = selected.id === root.id;
  const path = pathTo(tree, selected.id);
  const draft = drafts[selected.id] ?? '';
  const context = contextOf(selected, live);

  return (
    <>
      {rowDialog.dialog}
      <PanelHeader
        title="Agents"
        action={
          <span className="flex gap-1.5">
            <PaneRunBadges running={running} state={pauseAll} />
            {asking > 0 ? <Badge tone="warn">{asking} waiting for an answer</Badge> : null}
          </span>
        }
      />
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
      <div ref={halves} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-none overflow-auto" style={{ flexBasis: `${split}%` }}>
          <AgentTree
            nodes={nodes}
            selectedId={selected.id}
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
          {filter !== 'all' && !hasMatch(roles) ? (
            <p className="px-4 py-3 text-ui text-dim">{emptyFilterLines[filter]}</p>
          ) : null}
        </div>
        <SplitGrip split={split} onSplit={setSplit} container={halves} />
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="px-4 pt-3 pb-1.5">
            <Breadcrumb
              items={path.map((entry, index) => ({
                label: agentName(entry),
                ...(index < path.length - 1 ? { onSelect: () => onSelect(entry.id) } : {}),
              }))}
              action={
                isRoot ? undefined : (
                  <>
                    {selected.replacedBySessionId === null ? (
                      <HandOffControl
                        session={selected}
                        agentName={agentName(selected)}
                        contextText={context === null ? null : contextLabel(context)}
                        agentsRunning={runningBelow(tree, selected.id)}
                        request={handOff}
                        chipText="Handing off"
                      />
                    ) : null}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setParams({ id: selected.id })}
                    >
                      Open full ›
                    </Button>
                  </>
                )
              }
            />
          </div>
          <div className="flex flex-none flex-wrap gap-x-4 gap-y-1 border-b border-line px-4 pb-3 font-mono text-small text-dim">
            <span>{clockOf(selected, now)}</span>
            {context === null ? null : (
              <span>
                context <b className="font-medium text-fg">{contextLabel(context)}</b>
              </span>
            )}
            <span>
              cost <b className="font-medium text-fg">{formatUsdMicros(selected.ownCostMicros)}</b>
            </span>
            <span>
              runs <b className="font-medium text-fg">{selected.runCount}</b>
            </span>
          </div>
          {handOff.refusal === null || isRoot ? null : (
            <div className="flex-none px-4 pt-3">
              <HandOffFailure refusal={handOff.refusal} onRetry={handOff.send} />
            </div>
          )}
          {isRoot ? (
            <div className="min-h-0 flex-1 overflow-auto px-4 pt-4">
              <InlineNotice boxed>
                {agentName(selected)} is the session in the middle. Select an agent in the tree to
                follow its work here.
              </InlineNotice>
            </div>
          ) : (
            <SessionStream
              key={selected.id}
              session={selected}
              tree={tree}
              store={store}
              agentName={agentName}
              compact
              selectedAgentId={selectedId}
              onSelectAgent={onSelect}
              onForceSend={(item) => onForceSend(selected.id, item)}
            />
          )}
          <PaneFoot
            session={selected}
            agent={agentName(selected)}
            isRoot={isRoot}
            active={selected.state !== 'idle' || live.open}
            draft={draft}
            onDraftChange={(next) => setDrafts({ ...drafts, [selected.id]: next })}
            onSend={() => {
              if (onSend(selected.id, draft)) {
                setDrafts({ ...drafts, [selected.id]: '' });
              }
            }}
          />
        </div>
      </div>
    </>
  );
};
