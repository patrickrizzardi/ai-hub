import type { ReactElement, RefObject } from 'react';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { ReactionView } from '@shared/validation/Reaction';

import { InlineNotice } from '@/components/ui/InlineNotice';
import { QueuedMessage } from '@/components/ui/QueuedMessage';
import { Spinner } from '@/components/ui/Spinner';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { formatElapsed } from '@/lib/duration';

import { useSessionFiles } from '../api/files';
import { useSessionImages } from '../api/images';
import { useTranscript } from '../api/queries';
import { useSessionQuestions } from '../api/questions';
import { useSessionWalkthroughs } from '../api/walkthroughs';
import { useSessionReactions } from '../api/reactions';
import type { SessionTreeEntry, SessionView } from '../api/types';
import type { LiveSession, QueuedItem } from '../logic/live';
import type { JumpTarget } from '../logic/media';
import { awaitsSettle } from '../logic/live';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import type { ContentsModel } from '../contents/useContentsModel';
import { useContentsModel } from '../contents/useContentsModel';
import { createOpenRows } from '../logic/openRows';
import type { ToolCall } from '../logic/tools';
import { hasStoppableStep, openTool, toolCalls } from '../logic/tools';
import { assembleTranscript } from '../logic/transcript';
import { rowHoldingTarget } from '../logic/reactionRows';
import type { ReactionQueueState } from '../reactions/ReactionsContext';
import { ReactionsProvider } from '../reactions/ReactionsContext';
import { countsAsNew, estimateRow, flattenEntries } from '../logic/rows';
import { useRowWindow } from '../useRowWindow';
import { JumpToEnd } from './JumpToEnd';
import { MessageAttachments } from './MessageAttachments';
import { OpenRowsContext, StreamRow } from './StreamRow';

interface SessionStreamProps {
  readonly session: SessionView;
  /** The whole tree the page shows, for the cards of the sessions this one dispatched. */
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly agentName: (session: SessionView) => string;
  /** The narrow agent pane: your bubbles take the column's width. */
  readonly compact?: boolean;
  readonly selectedAgentId: string;
  readonly onSelectAgent: (id: string) => void;
  /** Force send was pressed for a queued message. */
  readonly onForceSend: (item: QueuedItem) => void;
  /** Told the key of each chat row each time it renders; for profiling and tests. */
  readonly onRowRender?: (key: string) => void;
  /**
   * Set to what scrolls the chat to the message that carries an image and flashes it ("Jump to
   * message" in the image viewer); it answers false when no message shown carries it.
   */
  readonly jumpRef?: RefObject<((target: JumpTarget) => boolean) | null>;
  /**
   * Set to be told the session's table of contents: your messages and the headings in the agent's
   * replies, with where the reader is among them and a jump. Told null when there are too few
   * points, and when the chat goes away.
   */
  readonly onContents?: (model: ContentsModel | null) => void;
}

const noReactions: ReadonlyArray<ReactionView> = [];

/** What the agent is doing, for a queued message's "after its current step": the tool call first. */
const doingOf = (tool: ToolCall | null, session: SessionView, live: LiveSession): string => {
  if (tool !== null) {
    return tool.label;
  }
  if (session.askingOwner) {
    return 'waiting for your answer';
  }
  if (session.state === 'waiting') {
    return 'waiting on its agents';
  }
  return { thinking: 'thinking', writing: 'writing', null: 'working' }[live.activity ?? 'null'];
};

/** How many images and files a queued message carries. */
const attachedCount = (item: QueuedItem): number =>
  (item.images?.length ?? 0) + (item.files?.length ?? 0);

/** A message waiting for the agent, with how long its current work has run. */
const Queued = ({
  item,
  session,
  live,
  agent,
  compact,
  tool,
  onForceSend,
}: {
  readonly tool: ToolCall | null;
  readonly item: QueuedItem;
  readonly session: SessionView;
  readonly live: LiveSession;
  readonly agent: string;
  readonly compact: boolean;
  readonly onForceSend: (item: QueuedItem) => void;
}): ReactElement => {
  const now = useNow();
  const startedAt =
    session.state !== 'idle' && session.lastRunAt !== null
      ? Date.parse(session.lastRunAt)
      : (live.openedAt ?? now);
  const doing = doingOf(tool, session, live);
  return (
    <QueuedMessage
      source={item.text}
      {...(attachedCount(item) === 0
        ? {}
        : {
            attachments: <MessageAttachments images={item.images ?? []} files={item.files ?? []} />,
          })}
      agent={agent}
      step={`${doing}, ${formatElapsed(now - (tool?.startedAt ?? startedAt))}`}
      canForceSend={hasStoppableStep(session, tool) && !item.interrupting}
      onForceSend={() => onForceSend(item)}
      held={session.pause !== 'none'}
      fill={compact}
    />
  );
};

/**
 * One session's chat: your messages, the agent's narration and answers, thinking, notices, a card
 * for each agent it dispatched where the dispatch happened, and a card for each question it asked
 * you where it asked it. A message you sent while the
 * agent was busy waits at the foot as a queued bubble with Force send.
 *
 * Only the rows at the reader's place are in the page (`useRowWindow`), and a live delta renders
 * only the rows whose content changed (`StreamRow`), so a chat of any length costs what a screenful
 * does. The browser's find-in-page does not see the rows that are out of the page.
 */
export const SessionStream = ({
  session,
  tree,
  store,
  agentName,
  compact = false,
  selectedAgentId,
  onSelectAgent,
  onForceSend,
  onRowRender,
  jumpRef,
  onContents,
}: SessionStreamProps): ReactElement => {
  const live = useLiveSession(store, session.id);
  const transcript = useTranscript(session.id, awaitsSettle(live));
  const active = session.state !== 'idle' || live.open;
  const questions = useSessionQuestions(session.id);
  const walkthroughs = useSessionWalkthroughs(session.id);
  const sessionImages = useSessionImages(session.id);
  const sessionFiles = useSessionFiles(session.id);
  const reactionsRead = useSessionReactions(session.id);
  const reactions = reactionsRead.data ?? noReactions;
  const entries = useMemo(
    () =>
      assembleTranscript({
        messages: transcript.data?.messages ?? [],
        live,
        children: tree.filter((entry) => entry.parentSessionId === session.id),
        questions: questions.data ?? [],
        walkthroughs: walkthroughs.data ?? [],
        active,
        forwards: (sessionImages.data ?? []).filter((image) => image.source === 'forward'),
        sessionFiles: sessionFiles.data ?? [],
        reactions,
        senderName: (sessionId) => {
          const sender = tree.find((entry) => entry.id === sessionId);
          return sender === undefined ? 'Agent' : agentName(sender);
        },
      }),
    [
      transcript.data,
      live,
      tree,
      session.id,
      questions.data,
      walkthroughs.data,
      sessionImages.data,
      reactions,
      active,
      agentName,
    ],
  );
  const stepTool = useMemo(
    () => openTool(toolCalls(transcript.data?.messages ?? [], live), active),
    [active, transcript.data, live],
  );
  const name = agentName(session);

  const [turnFolds] = useState(createOpenRows);
  const openTurns = useSyncExternalStore(turnFolds.subscribe, turnFolds.snapshot);
  const onToggleTurn = useCallback(
    (key: string, open: boolean) => turnFolds.setOpen(key, open),
    [turnFolds],
  );
  const rows = useMemo(
    () => flattenEntries(entries, { compact, openTurns, active }),
    [entries, compact, openTurns, active],
  );
  const keys = useMemo(() => rows.map((row) => row.key), [rows]);
  const countKeys = useMemo(
    () => (compact ? [] : rows.filter(countsAsNew).map((row) => row.key)),
    [rows, compact],
  );
  const estimate = useCallback(
    (index: number) => {
      const row = rows[index];
      return row === undefined ? 0 : estimateRow(row, compact);
    },
    [rows, compact],
  );
  const { scroller, list, onScroll, measure, range, before, after, reveal, end, jumpToEnd } =
    useRowWindow({
      keys,
      estimate,
      countKeys,
    });
  useContentsModel({ rows, scroller, reveal, onContents });
  useLayoutEffect(() => {
    if (jumpRef === undefined) {
      return undefined;
    }
    jumpRef.current = (target): boolean => {
      const holds = (held: ReadonlyArray<{ readonly id: string }>): boolean =>
        held.some((one) => one.id === target.id);
      const row = rows.find(
        (candidate) =>
          (candidate.kind === 'user' &&
            (holds(candidate.entry.images) || holds(candidate.entry.files))) ||
          (candidate.kind === 'part' &&
            ((candidate.part.kind === 'images' && holds(candidate.part.images)) ||
              (candidate.part.kind === 'files' && holds(candidate.part.files)))),
      );
      return row === undefined ? false : reveal(row.key);
    };
    return (): void => {
      jumpRef.current = null;
    };
  }, [jumpRef, rows, reveal]);

  // what is open lives here, not in the rows, which are unmounted when they scroll out of the page
  const [openRows] = useState(createOpenRows);

  // rows are skipped unless their content changed, so what they call must keep its identity
  const latest = useRef({ onSelectAgent });
  useLayoutEffect(() => {
    latest.current = { onSelectAgent };
  });
  const select = useCallback((id: string) => latest.current.onSelectAgent(id), []);

  const jumpToLatest = useRef<(targetKey: string) => void>(() => undefined);
  useLayoutEffect(() => {
    jumpToLatest.current = (targetKey): void => {
      const row = rowHoldingTarget(rows, targetKey);
      if (row !== undefined) {
        reveal(row.key);
      }
    };
  });
  const jumpToReacted = useCallback((targetKey: string) => jumpToLatest.current(targetKey), []);
  const doing = doingOf(stepTool, session, live);
  const since =
    stepTool?.startedAt ??
    (session.state !== 'idle' && session.lastRunAt !== null
      ? Date.parse(session.lastRunAt)
      : live.openedAt);
  const forceSendQueue = useCallback(
    () => onForceSend({ key: 'reaction-force-send', text: '', at: 0, interrupting: false }),
    [onForceSend],
  );
  const canForceSend = hasStoppableStep(session, stepTool);
  const held = session.pause !== 'none';
  const queueState = useMemo<ReactionQueueState>(
    () => ({ step: doing, since, canForceSend, held, onForceSend: forceSendQueue }),
    [doing, since, canForceSend, held, forceSendQueue],
  );

  const queuedLead = compact ? 'pt-0.5' : 'pt-3.5';
  return (
    <ReactionsProvider
      sessionId={session.id}
      agent={name}
      retired={session.retired}
      reactions={reactions}
      queue={queueState}
      jumpTo={jumpToReacted}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scroller}
          role="region"
          aria-label="Conversation transcript"
          onScroll={onScroll}
          // the window holds the view in place itself; the browser's own adjustment would add to it.
          // relative: the `sr-only` labels of the rows are absolute, and with no positioned scroller
          // their containing block is a wrapper outside it, so a long chat stretched the page's own
          // scroll range by the distance to its last row (the page then scrolled past the shell)
          className="relative min-h-0 flex-1 overflow-auto [overflow-anchor:none]"
        >
          <div
            className={cx(
              'mx-auto grid w-full max-w-[820px] grid-cols-[minmax(0,1fr)] content-start',
              // a phone's chat keeps the mockup's 12px gutters
              compact ? 'px-3 pt-2 pb-4' : 'px-6 pt-5 pb-7 max-sm:px-3',
            )}
          >
            {transcript.isPending ? (
              <Spinner className="m-auto" label="Loading the conversation" />
            ) : null}
            {transcript.isError ? (
              <InlineNotice tone="warn" boxed>
                The conversation could not be loaded: {transcript.error.message}
              </InlineNotice>
            ) : null}
            <OpenRowsContext value={openRows}>
              <div ref={list} className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
                <div aria-hidden="true" style={{ height: before }} />
                {rows.slice(range.start, range.end).map((row) => {
                  const dispatch =
                    row.kind === 'part' && row.part.kind === 'dispatch' ? row.part : null;
                  const child =
                    dispatch === null
                      ? undefined
                      : tree.find((entry) => entry.id === dispatch.childId);
                  return (
                    <StreamRow
                      key={row.key}
                      row={row}
                      compact={compact}
                      active={active}
                      name={name}
                      store={store}
                      child={child}
                      childName={child === undefined ? '' : agentName(child)}
                      tree={child === undefined ? undefined : tree}
                      selected={child !== undefined && selectedAgentId === child.id}
                      onSelectAgent={select}
                      onToggleTurn={onToggleTurn}
                      measure={measure}
                      onRender={onRowRender}
                    />
                  );
                })}
                <div aria-hidden="true" style={{ height: after }} />
              </div>
            </OpenRowsContext>
            {live.queued.map((item, position) => (
              <div
                key={item.key}
                className={cx(
                  'grid min-w-0 grid-cols-[minmax(0,1fr)]',
                  rows.length === 0 && position === 0 ? '' : queuedLead,
                )}
              >
                <Queued
                  item={item}
                  session={session}
                  live={live}
                  agent={name}
                  compact={compact}
                  tool={stepTool}
                  onForceSend={onForceSend}
                />
              </div>
            ))}
            {transcript.isSuccess && rows.length === 0 && live.queued.length === 0 ? (
              <p className="m-0 text-ui text-dim">No messages yet.</p>
            ) : null}
          </div>
        </div>
        {compact ? null : <JumpToEnd shown={!end.atEnd} unseen={end.unseen} onJump={jumpToEnd} />}
      </div>
    </ReactionsProvider>
  );
};
