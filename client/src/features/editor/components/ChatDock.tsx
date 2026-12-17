import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Menu } from '@/components/ui/Menu';
import { Splitter } from '@/components/ui/Splitter';
import { StatusDot } from '@/components/ui/StatusDot';
import { cx } from '@/lib/cx';
import { clampSplit } from '@/lib/splitter';

import { newestLead } from '../../projects/leadSession';
import { useProjectLeads, useSessionsByIds } from '../../sessions/api/boundedReads';
import { HandOffProvider } from '../../sessions/handOffState';
import { createLiveStore } from '../../sessions/logic/liveStore';
import { useNames } from '../../sessions/useNames';
import { useOpenQuestions } from '../api/dockQuestions';
import type { DockTab } from '../logic/dock';
import { DOCK_LIMITS, DOCK_RAIL, dockDefaultWidth, dockTabs } from '../logic/dock';
import type { Lane } from '../logic/lanes';
import type { WorktreeRow } from '../logic/worktrees';
import { worktreeSessionIds } from '../logic/worktrees';
import { DockChat } from './DockChat';
import { LaneBadge } from './LaneBadge';
import { PinnedQuestion } from './PinnedQuestion';

/** An agent's dot in the dock: amber when it waits on you, green while it works. */
const TabDot = ({ tab }: { readonly tab: DockTab }): ReactElement | null => {
  const state = tab.row?.state;
  if (state === undefined || state === null) {
    return null;
  }
  if (state === 'need') {
    return <StatusDot status="warn" label="needs input" size="md" pulse={false} />;
  }
  return (
    <StatusDot
      status={state === 'run' ? 'ok' : 'wait'}
      label={state === 'run' ? 'working' : 'waiting'}
      size="md"
    />
  );
};

const tabClasses = (active: boolean): string =>
  cx(
    'flex h-11 flex-none items-center gap-1.5 border-0 bg-transparent px-2.5 text-label whitespace-nowrap',
    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc',
    active ? 'bg-hover text-fg shadow-[inset_0_-2px_var(--color-acc)]' : 'text-dim hover:text-fg',
  );

/** What the switcher's button says: the open chat. */
const switcherLabel = (active: DockTab | undefined): string => {
  if (active === undefined) {
    return 'Chat';
  }
  return active.kind === 'main' ? `Main · ${active.name}` : active.name;
};

/** The 1080 form of the tabs: "Main · Tessa ▾" opens a list of the chats, with "N needs you" beside it. */
const TabSwitcher = ({
  tabs,
  active,
  waiting,
  onPick,
}: {
  readonly tabs: ReadonlyArray<DockTab>;
  readonly active: DockTab | undefined;
  readonly waiting: number;
  readonly onPick: (sessionId: string) => void;
}): ReactElement => (
  <>
    <Menu
      aria-label="Chats"
      width="w-[280px]"
      items={tabs.map((tab) => ({
        label: tab.lane === null ? `Main · ${tab.name}` : `${tab.lane.monogram} · ${tab.name}`,
        checked: tab.sessionId === active?.sessionId,
        onSelect: () => onPick(tab.sessionId),
      }))}
      trigger={
        <button type="button" className={tabClasses(true)}>
          {switcherLabel(active)}
          <span aria-hidden="true">▾</span>
        </button>
      }
    />
    {waiting === 0 ? null : (
      <span className="flex items-center gap-1.5 text-label text-dim">
        <StatusDot status="warn" label="waiting" size="md" pulse={false} />
        {waiting} {waiting === 1 ? 'needs you' : 'need you'}
      </span>
    )}
  </>
);

/** The 2560 form: the main chat, then a badge and dot for each agent at work. */
const PeekTabs = ({
  tabs,
  active,
  onPick,
}: {
  readonly tabs: ReadonlyArray<DockTab>;
  readonly active: DockTab | undefined;
  readonly onPick: (sessionId: string) => void;
}): ReactElement => (
  <div
    role="tablist"
    aria-label="Chats"
    className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
  >
    {tabs.map((tab) => (
      <button
        key={tab.sessionId}
        type="button"
        role="tab"
        aria-selected={tab.sessionId === active?.sessionId}
        {...(tab.lane === null ? {} : { 'aria-label': `${tab.lane.monogram} ${tab.name}` })}
        title={tab.name}
        onClick={() => onPick(tab.sessionId)}
        className={tabClasses(tab.sessionId === active?.sessionId)}
      >
        {tab.lane === null ? (
          `Main · ${tab.name}`
        ) : (
          <>
            <LaneBadge lane={tab.lane} />
            <TabDot tab={tab} />
          </>
        )}
      </button>
    ))}
  </div>
);

/** The collapsed rail: one button to open the dock, and how many questions wait on you. */
const Rail = ({
  waiting,
  onOpen,
}: {
  readonly waiting: number;
  readonly onOpen: () => void;
}): ReactElement => (
  <div className="flex h-full flex-col items-center gap-2 py-2">
    <Button
      variant="ghost"
      size="sm"
      aria-label="Open the chat"
      title="Open the chat"
      onClick={onOpen}
    >
      ⇤
    </Button>
    {waiting === 0 ? null : (
      <span
        role="status"
        aria-label={`${waiting} waiting on you`}
        className="rounded-chip bg-warn px-1.5 py-[3px] font-mono text-micro font-medium text-on-warn"
      >
        {waiting}
      </span>
    )}
    <span className="mt-1 text-small text-dim [writing-mode:vertical-rl]">Chat</span>
  </div>
);

/**
 * The chat dock on the Editor's right (ui-standards "Editor"): the project's lead chat always
 * beside the code, a peek tab for each agent at work, and the first open question pinned on top.
 * Drag its inner edge for 360–900px or collapse it to a 40px rail that keeps the waiting count.
 * The chats are the Sessions page's own conversations.
 */
export const ChatDock = ({
  projectId,
  rows,
  lanes,
  wide,
  onOpenSessions,
}: {
  readonly projectId: number;
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  /** The 2560 layout: peek tabs, 600px by default. Otherwise the switcher and 400px. */
  readonly wide: boolean;
  readonly onOpenSessions: () => void;
}): ReactElement => {
  const leads = useProjectLeads(projectId);
  const worktreeSessions = useSessionsByIds(worktreeSessionIds(rows.map((row) => row.worktree)));
  const names = useNames();
  const [store] = useState(createLiveStore);
  const [width, setWidth] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  // the width change of a collapse or an expand animates; a drag never does
  const [animating, setAnimating] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  const main = newestLead(leads.data ?? [], projectId);
  const tabs = dockTabs({
    main,
    rows,
    lanes,
    sessions: worktreeSessions.data ?? [],
    agentName: names.agentName,
  });
  const [firstTab] = tabs;
  const active = tabs.find((tab) => tab.sessionId === picked) ?? firstTab;
  const questions = useOpenQuestions(tabs.map((tab) => tab.sessionId));
  const [pinned] = questions;
  const pinnedTab = tabs.find((tab) => tab.sessionId === pinned?.sessionId);
  const size = clampSplit(width ?? dockDefaultWidth(wide), DOCK_LIMITS);

  const toggle = (next: boolean): void => {
    setAnimating(true);
    setCollapsed(next);
  };
  const expanded = (
    <>
      <div className="flex h-11 flex-none items-center gap-2 border-b border-line-solid px-2">
        {wide ? (
          <PeekTabs tabs={tabs} active={active} onPick={setPicked} />
        ) : (
          <TabSwitcher tabs={tabs} active={active} waiting={questions.length} onPick={setPicked} />
        )}
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          aria-label="Collapse the chat"
          title="Collapse the chat"
          onClick={() => toggle(true)}
        >
          ⇥
        </Button>
      </div>
      {pinned === undefined || pinnedTab === undefined ? null : (
        <div className="flex-none px-3 pt-2.5">
          <PinnedQuestion
            question={pinned}
            tab={pinnedTab}
            onReply={() => setPicked(pinnedTab.sessionId)}
          />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        {active === undefined ? (
          <div className="m-auto grid max-w-[36ch] justify-items-start gap-2 px-4">
            <p className="m-0 text-ui leading-normal text-dim">
              This project has no lead session yet, so there is no chat to show beside the code.
            </p>
            <Button variant="secondary" onClick={onOpenSessions}>
              Open Sessions
            </Button>
          </div>
        ) : (
          <DockChat
            key={active.sessionId}
            sessionId={active.sessionId}
            store={store}
            onSelectAgent={(sessionId) => {
              if (tabs.some((tab) => tab.sessionId === sessionId)) {
                setPicked(sessionId);
              }
            }}
          />
        )}
      </div>
    </>
  );
  const body = collapsed ? (
    <Rail waiting={questions.length} onOpen={() => toggle(false)} />
  ) : (
    expanded
  );

  return (
    <HandOffProvider>
      <aside
        aria-label="Chat"
        style={{ width: collapsed ? DOCK_RAIL : size }}
        onTransitionEnd={() => setAnimating(false)}
        className={cx(
          'relative flex min-h-0 flex-none flex-col border-l border-line-solid bg-rail',
          animating &&
            (collapsed
              ? 'transition-[width] duration-120 ease-in motion-reduce:transition-none'
              : 'transition-[width] duration-150 ease-out motion-reduce:transition-none'),
        )}
      >
        {collapsed ? null : (
          <Splitter
            aria-label="Resize the chat"
            orientation="vertical"
            grows="backward"
            size={size}
            limits={DOCK_LIMITS}
            onSizeChange={(next) => {
              setAnimating(false);
              setWidth(next);
            }}
            onReset={() => setWidth(null)}
            className="absolute inset-y-0 -left-1 z-10"
          />
        )}
        {body}
      </aside>
    </HandOffProvider>
  );
};
