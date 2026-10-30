import type { ReactElement } from 'react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { AgentMessage, InterimLine } from '@/components/ui/AgentMessage';
import { DispatchCard } from '@/components/ui/DispatchCard';
import { FinalAnswer } from '@/components/ui/FinalAnswer';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { NoteTag } from '@/components/ui/NoteTag';
import { QueuedMessage } from '@/components/ui/QueuedMessage';
import { Spinner } from '@/components/ui/Spinner';
import { ThinkingEvent } from '@/components/ui/ThinkingEvent';
import { UserMessage } from '@/components/ui/UserMessage';
import { assertNever } from '@/lib/assertNever';
import { useNow } from '@/lib/clock';
import { formatElapsed, formatUsdMicros } from '@/lib/duration';
import { cx } from '@/lib/cx';

import { useTranscript } from '../api/queries';
import type { SessionTreeEntry, SessionView } from '../api/types';
import type { LiveSession, QueuedItem } from '../logic/live';
import { awaitsSettle } from '../logic/live';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import { agentStatus, clockOf, descendants, stepLine } from '../logic/present';
import type { Part } from '../logic/transcript';
import { assembleTranscript } from '../logic/transcript';

interface SessionStreamProps {
  readonly session: SessionView;
  /** The whole tree the page shows, for the cards of the sessions this one dispatched. */
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly agentName: (session: SessionView) => string;
  /** The agent that dispatched this session, when one did. */
  readonly dispatcher: string | null;
  /** The narrow agent pane: your bubbles take the column's width. */
  readonly compact?: boolean;
  readonly selectedAgentId: string;
  readonly onSelectAgent: (id: string) => void;
  /** Stop and send was confirmed for a queued message. */
  readonly onStopAndSend: (item: QueuedItem) => void;
}

/** A dispatch card for one session below this one, kept current by its pushed row. */
const CardFor = ({
  child,
  tree,
  store,
  name,
  selected,
  onSelect,
}: {
  readonly child: SessionTreeEntry;
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly name: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): ReactElement => {
  const now = useNow();
  const live = useLiveSession(store, child.id);
  const below = descendants(tree, child.id);
  const runningChildren = tree.filter(
    (other) => other.parentSessionId === child.id && other.state !== 'idle',
  ).length;
  return (
    <DispatchCard
      agent={name}
      task={child.title ?? 'Untitled session'}
      status={agentStatus(child)}
      step={stepLine(child, now, live, runningChildren)}
      elapsed={clockOf(child, now)}
      {...(below > 0 ? { subAgents: below } : {})}
      cost={formatUsdMicros(child.subtreeCostMicros)}
      selected={selected}
      onSelect={onSelect}
    />
  );
};

const ThinkingPart = ({
  part,
}: {
  readonly part: Extract<Part, { kind: 'thinking' }>;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  return (
    <ThinkingEvent
      duration={`${part.seconds}s`}
      paragraphs={part.text.split(/\n{2,}/).filter((paragraph) => paragraph.trim() !== '')}
      open={open}
      onOpenChange={setOpen}
    />
  );
};

/** A message waiting for the agent, with how long its current work has run. */
const Queued = ({
  item,
  session,
  live,
  agent,
  compact,
  onStopAndSend,
}: {
  readonly item: QueuedItem;
  readonly session: SessionView;
  readonly live: LiveSession;
  readonly agent: string;
  readonly compact: boolean;
  readonly onStopAndSend: (item: QueuedItem) => void;
}): ReactElement => {
  const now = useNow();
  const busy = live.open || session.state !== 'idle';
  const startedAt =
    session.state !== 'idle' && session.lastRunAt !== null
      ? Date.parse(session.lastRunAt)
      : (live.openedAt ?? now);
  const doing =
    session.state === 'waiting'
      ? 'waiting on its agents'
      : ({ thinking: 'thinking', writing: 'writing', null: 'working' } as const)[
          live.activity ?? 'null'
        ];
  return (
    <QueuedMessage
      source={item.text}
      agent={agent}
      step={`${doing}, ${formatElapsed(now - startedAt)}`}
      canStopAndSend={busy && !item.interrupting}
      onStopAndSend={() => onStopAndSend(item)}
      fill={compact}
    />
  );
};

/**
 * One session's chat: your messages, the agent's narration and answers, thinking, notices, and a
 * card for each agent it dispatched where the dispatch happened. A message you sent while the
 * agent was busy waits at the foot as a queued bubble with Stop and send.
 */
export const SessionStream = ({
  session,
  tree,
  store,
  agentName,
  dispatcher,
  compact = false,
  selectedAgentId,
  onSelectAgent,
  onStopAndSend,
}: SessionStreamProps): ReactElement => {
  const live = useLiveSession(store, session.id);
  const transcript = useTranscript(session.id, awaitsSettle(live));
  const entries = useMemo(
    () =>
      assembleTranscript({
        messages: transcript.data?.messages ?? [],
        live,
        children: tree.filter((entry) => entry.parentSessionId === session.id),
        dispatcher,
      }),
    [transcript.data, live, tree, session.id, dispatcher],
  );
  const name = agentName(session);

  // follow the end of the chat while the reader is at it; reading further up is left alone
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && pinned.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [entries, live.queued]);

  const renderPart = (part: Part): ReactElement => {
    switch (part.kind) {
      case 'interim':
        return (
          <InterimLine key={part.key}>
            <span className="whitespace-pre-line">{part.text}</span>
          </InterimLine>
        );
      case 'final':
        return <FinalAnswer key={part.key} source={part.text} streaming={part.streaming} />;
      case 'cut':
        return (
          <InterimLine key={part.key}>
            <span className="line-through decoration-faint">{part.text}</span>{' '}
            <NoteTag
              tone="outline"
              tip={
                part.cut === 'discarded'
                  ? 'Written before you stopped the step and sent. The agent never saw it.'
                  : 'The turn ended before this was finished.'
              }
            >
              {part.cut}
            </NoteTag>
          </InterimLine>
        );
      case 'thinking':
        return <ThinkingPart key={part.key} part={part} />;
      case 'notice':
        return (
          <div key={part.key} className="pl-6">
            <InlineNotice tone={part.tone === 'warn' ? 'warn' : 'info'} boxed>
              {part.text}
            </InlineNotice>
          </div>
        );
      case 'dispatch': {
        const child = tree.find((entry) => entry.id === part.childId);
        return child === undefined ? (
          <span key={part.key} />
        ) : (
          <CardFor
            key={part.key}
            child={child}
            tree={tree}
            store={store}
            name={agentName(child)}
            selected={selectedAgentId === child.id}
            onSelect={() => onSelectAgent(child.id)}
          />
        );
      }
      default:
        return assertNever(part);
    }
  };

  return (
    <div
      ref={scroller}
      onScroll={(event) => {
        const element = event.currentTarget;
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      }}
      className="min-h-0 flex-1 overflow-auto"
    >
      <div
        className={cx(
          'mx-auto grid w-full max-w-[820px] grid-cols-[minmax(0,1fr)] content-start gap-3.5',
          compact ? 'px-3 pt-2 pb-4' : 'px-6 pt-5 pb-7',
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
        {entries.map((entry) =>
          entry.kind === 'user' ? (
            <UserMessage
              key={entry.key}
              source={entry.text}
              who={entry.undelivered ? `${entry.who} · not delivered` : entry.who}
              undelivered={entry.undelivered}
              fill={compact}
            />
          ) : (
            <AgentMessage key={entry.key} name={name}>
              {entry.parts.map(renderPart)}
            </AgentMessage>
          ),
        )}
        {live.queued.map((item) => (
          <Queued
            key={item.key}
            item={item}
            session={session}
            live={live}
            agent={name}
            compact={compact}
            onStopAndSend={onStopAndSend}
          />
        ))}
        {transcript.isSuccess && entries.length === 0 && live.queued.length === 0 ? (
          <p className="m-0 text-ui text-dim">No messages yet.</p>
        ) : null}
      </div>
    </div>
  );
};
