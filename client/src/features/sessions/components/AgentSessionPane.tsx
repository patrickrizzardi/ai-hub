import type { ReactElement } from 'react';

import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { Button } from '@/components/ui/Button';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { useNow } from '@/lib/clock';
import { formatUsdMicros } from '@/lib/duration';

import { AgentVerbs } from '../../agentControls/components/AgentVerbs';
import type { SessionTreeEntry, SessionView } from '../api/types';
import { useHandOffRequest } from '../handOffState';
import type { QueuedItem } from '../logic/live';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import { clockOf, contextLabel, contextOf } from '../logic/present';
import { HandOffControl, HandOffFailure } from './HandOffControl';
import { PaneFoot } from './PaneFoot';
import { SessionStream } from './SessionStream';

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

interface AgentSessionPaneProps {
  readonly selected: SessionTreeEntry;
  readonly root: SessionView;
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly agentName: (session: SessionView) => string;
  readonly onSelectAgent: (id: string) => void;
  readonly onOpenFull: (sessionId: string) => void;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly onSend: () => void;
  readonly onForceSend: (sessionId: string, item: QueuedItem) => void;
  readonly phone?: boolean;
}

/**
 * The lower half of the Agents pane for a selected agent of the tree: breadcrumb, meta line, its
 * stream folded to one line per event, and its own message box with Pause and Stop at the foot.
 */
export const AgentSessionPane = ({
  selected,
  root,
  tree,
  store,
  agentName,
  onSelectAgent,
  onOpenFull,
  draft,
  onDraftChange,
  onSend,
  onForceSend,
  phone = false,
}: AgentSessionPaneProps): ReactElement => {
  const now = useNow();
  const live = useLiveSession(store, selected.id);
  const handOff = useHandOffRequest(selected);
  const isRoot = selected.id === root.id;
  const path = pathTo(tree, selected.id);
  const context = contextOf(selected, live);
  const active = selected.state !== 'idle' || live.open;
  const showVerbs = active || selected.pause !== 'none';
  const crumbs = phone ? (
    <>
      <div className="flex min-h-11 flex-none items-center gap-1 border-b border-line px-1 text-ui">
        <button
          type="button"
          onClick={() => onSelectAgent(root.id)}
          className="min-h-11 cursor-pointer border-0 bg-transparent px-2 text-acc"
        >
          ‹ All agents
        </button>
        <span aria-hidden="true" className="text-faint">
          /
        </span>
        <b className="min-w-0 flex-1 truncate font-semibold">{agentName(selected)}</b>
      </div>
      {showVerbs && !isRoot ? (
        <div className="flex flex-none flex-wrap gap-2 border-b border-line px-2 py-2">
          <AgentVerbs session={selected} active={active} stretch />
        </div>
      ) : null}
    </>
  ) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {crumbs}
      {phone ? null : (
        <>
          <div className="px-4 pt-3 pb-1.5">
            <Breadcrumb
              items={path.map((entry, index) => ({
                label: agentName(entry),
                ...(index < path.length - 1 ? { onSelect: () => onSelectAgent(entry.id) } : {}),
              }))}
              action={
                isRoot ? undefined : (
                  <>
                    {selected.replacedBySessionId === null ? (
                      <HandOffControl
                        session={selected}
                        agentName={agentName(selected)}
                        contextText={context === null ? null : contextLabel(context)}
                        agentsRunning={selected.agentsRunning}
                        request={handOff}
                        chipText="Handing off"
                      />
                    ) : null}
                    <Button variant="ghost" size="sm" onClick={() => onOpenFull(selected.id)}>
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
        </>
      )}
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
          selectedAgentId={selected.id}
          onSelectAgent={onSelectAgent}
          onForceSend={(item) => onForceSend(selected.id, item)}
        />
      )}
      <PaneFoot
        session={selected}
        agent={agentName(selected)}
        isRoot={isRoot}
        active={active}
        phone={phone}
        draft={draft}
        onDraftChange={onDraftChange}
        onSend={onSend}
      />
    </div>
  );
};
