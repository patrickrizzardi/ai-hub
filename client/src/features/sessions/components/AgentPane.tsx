import type { ReactElement } from 'react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import type { AgentNode } from '@/components/ui/AgentTree';
import { AgentTree } from '@/components/ui/AgentTree';
import { Badge } from '@/components/ui/Badge';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { Button } from '@/components/ui/Button';
import { Composer } from '@/components/ui/Composer';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { PanelHeader } from '@/components/ui/Panel';
import { StatusDot } from '@/components/ui/StatusDot';
import { useNow } from '@/lib/clock';
import { formatUsdMicros } from '@/lib/duration';

import type { SessionTreeEntry, SessionView } from '../api/types';
import type { QueuedItem } from '../logic/live';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import { clockOf, treeNodes } from '../logic/present';
import { PauseControls } from './PauseControls';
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
  readonly onStop: (sessionId: string) => void;
  readonly onPause: (sessionId: string) => void;
  readonly onResume: (sessionId: string) => void;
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

const Note = ({ children }: { readonly children: string }): ReactElement => (
  <div className="flex-none border-t border-line px-3 py-3 text-ui text-dim">{children}</div>
);

/**
 * The foot of the pane: the selected agent's own message box with Pause and Stop. The conductor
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
  onStop,
  onPause,
  onResume,
}: {
  readonly session: SessionView;
  readonly agent: string;
  readonly isRoot: boolean;
  readonly active: boolean;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly onPause: () => void;
  readonly onResume: () => void;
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
      {...(active ? { onStop } : {})}
      stopLabel="Stop"
      actions={
        <PauseControls
          session={session}
          active={active}
          onPause={onPause}
          onResume={onResume}
          size="sm"
        />
      }
    />
  );
};

/**
 * The right pane: the dispatch tree pinned on top, the selected agent's stream below it, and at
 * the foot that agent's own message box with Pause and Stop.
 */
export const AgentPane = ({
  root,
  tree,
  store,
  agentName,
  selectedId,
  onSelect,
  onSend,
  onStop,
  onPause,
  onResume,
  onForceSend,
}: AgentPaneProps): ReactElement => {
  const [, setParams] = useSearchParams();
  const now = useNow();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [first] = tree;
  const selected = tree.find((entry) => entry.id === selectedId) ?? first;
  const live = useLiveSession(store, selected?.id ?? null);
  if (selected === undefined) {
    return <></>;
  }

  const nodes: ReadonlyArray<AgentNode> = treeNodes(tree, now, agentName, (id) => store.get()[id]);
  const running = tree.filter((entry) => entry.state !== 'idle' && !entry.asking).length;
  const asking = tree.filter((entry) => entry.asking).length;
  const isRoot = selected.id === root.id;
  const path = pathTo(tree, selected.id);
  const draft = drafts[selected.id] ?? '';

  return (
    <>
      <PanelHeader
        title="Agents"
        action={
          <span className="flex gap-1.5">
            <Badge tone="ok">
              <StatusDot status="ok" label="running" />
              {running} running
            </Badge>
            {asking > 0 ? <Badge tone="warn">{asking} waiting for an answer</Badge> : null}
          </span>
        }
      />
      <AgentTree nodes={nodes} selectedId={selected.id} onSelect={onSelect} />
      <div className="px-4 pt-3 pb-1.5">
        <Breadcrumb
          items={path.map((entry, index) => ({
            label: agentName(entry),
            ...(index < path.length - 1 ? { onSelect: () => onSelect(entry.id) } : {}),
          }))}
          action={
            isRoot ? undefined : (
              <Button variant="ghost" size="sm" onClick={() => setParams({ id: selected.id })}>
                Open full ›
              </Button>
            )
          }
        />
      </div>
      <div className="flex flex-none gap-4 border-b border-line px-4 pb-3 font-mono text-small text-dim">
        <span>{clockOf(selected, now)}</span>
        <span>
          cost <b className="font-medium text-fg">{formatUsdMicros(selected.ownCostMicros)}</b>
        </span>
        <span>
          runs <b className="font-medium text-fg">{selected.runCount}</b>
        </span>
      </div>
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
        onStop={() => onStop(selected.id)}
        onPause={() => onPause(selected.id)}
        onResume={() => onResume(selected.id)}
      />
    </>
  );
};
