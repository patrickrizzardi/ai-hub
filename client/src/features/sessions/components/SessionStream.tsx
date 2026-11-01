import type { ReactElement } from 'react';
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { AgentMessage, InterimLine } from '@/components/ui/AgentMessage';
import { DispatchCard } from '@/components/ui/DispatchCard';
import { EventRow } from '@/components/ui/EventRow';
import { FinalAnswer } from '@/components/ui/FinalAnswer';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { NoteTag } from '@/components/ui/NoteTag';
import { QueuedMessage } from '@/components/ui/QueuedMessage';
import { Spinner } from '@/components/ui/Spinner';
import { ThinkingEvent } from '@/components/ui/ThinkingEvent';
import { ToolEvent, ToolOutput, ToolReply } from '@/components/ui/ToolEvent';
import { UserMessage } from '@/components/ui/UserMessage';
import { assertNever } from '@/lib/assertNever';
import { useNow } from '@/lib/clock';
import { formatCallTime, formatElapsed, formatUsdMicros } from '@/lib/duration';
import { cx } from '@/lib/cx';

import { useTranscript } from '../api/queries';
import type { SessionTreeEntry, SessionView } from '../api/types';
import type { LiveSession, QueuedItem } from '../logic/live';
import { awaitsSettle } from '../logic/live';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import {
  agentStatus,
  clockOf,
  contextLabel,
  contextOf,
  descendants,
  previewOf,
  stepLine,
} from '../logic/present';
import type { ToolCall } from '../logic/tools';
import { isOpen, isReplyTool, openTool, replySections, toolCalls, toolWords } from '../logic/tools';
import type { Part } from '../logic/transcript';
import { assembleTranscript } from '../logic/transcript';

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
  // the child's calls are read the way the page reads a selected agent's: transcript plus live
  const transcript = useTranscript(child.id, awaitsSettle(live));
  const calls = useMemo(
    () => toolCalls(transcript.data?.messages ?? [], live),
    [transcript.data, live],
  );
  const below = descendants(tree, child.id);
  const runningChildren = tree.filter(
    (other) => other.parentSessionId === child.id && other.state !== 'idle',
  ).length;
  const tool = openTool(calls, child.state === 'running');
  return (
    <DispatchCard
      agent={name}
      task={child.title ?? 'Untitled session'}
      status={agentStatus(child)}
      step={tool === null ? stepLine(child, now, live, runningChildren) : `▸ ${tool.label}`}
      steps={calls.length}
      elapsed={clockOf(child, now)}
      {...(below > 0 ? { subAgents: below } : {})}
      cost={formatUsdMicros(child.subtreeCostMicros)}
      {...contextProp(contextOf(child, live))}
      selected={selected}
      onSelect={onSelect}
    />
  );
};

const contextProp = (fill: ReturnType<typeof contextOf>): { context?: string } =>
  fill === null ? {} : { context: contextLabel(fill) };

/**
 * The agent pane's fold: a message, an answer or a line of narration as one collapsed row, its
 * first line as the preview, opening to the whole thing. The pane is narrow and follows several
 * agents, so everything starts folded, like the thinking and tool rows beside it.
 */
const Folded = ({
  icon,
  name,
  text,
  trailing,
  children,
}: {
  readonly icon: ReactElement;
  readonly name: string;
  readonly text: string;
  readonly trailing?: string;
  readonly children: ReactElement;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  return (
    <EventRow
      icon={icon}
      name={name}
      detail={<span className="font-sans text-dim">{previewOf(text)}</span>}
      {...(trailing === undefined
        ? {}
        : {
            trailing: <span className="flex-none font-mono text-small text-faint">{trailing}</span>,
          })}
      open={open}
      onOpenChange={setOpen}
    >
      {open ? <div className="pt-1 pb-2.5">{children}</div> : null}
    </EventRow>
  );
};

/**
 * One tool call as a row that opens to its output; a call still waiting shows a spinner. A hub
 * tool that hands back another agent's words (a report, an answer) opens to them as prose.
 */
const ToolPart = ({
  call,
  active,
}: {
  readonly call: ToolCall;
  /** The agent is working, so a call with no result yet is still running. */
  readonly active: boolean;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const now = useNow();
  const { name, detail } = toolWords(call);
  const { result } = call;
  const running = isOpen(call, active);
  let duration = '—';
  if (result !== null) {
    duration = formatCallTime(result.durationMs);
  } else if (running && call.startedAt !== null) {
    duration = formatCallTime(now - call.startedAt);
  }
  let tip = 'The call never answered: the run ended or was stopped first.';
  if (running) {
    tip = 'Still running. The time is how long the call has been going.';
  } else if (result !== null) {
    tip = result.ok
      ? `Finished without an error in ${duration}.`
      : `The call returned an error after ${duration}.`;
  }
  let status: 'running' | 'done' | 'failed' = 'failed';
  if (running) {
    status = 'running';
  } else if (result?.ok === true) {
    status = 'done';
  }
  let output: ReactElement | null = null;
  if (result !== null && result.output !== '') {
    output = isReplyTool(call) ? (
      <ToolReply sections={replySections(result.output)} />
    ) : (
      <ToolOutput>{result.output}</ToolOutput>
    );
  }
  return (
    <ToolEvent
      tool={name}
      target={detail}
      duration={duration}
      status={status}
      tip={tip}
      open={open}
      onOpenChange={setOpen}
    >
      {output}
    </ToolEvent>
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
      {...(part.seconds === undefined ? {} : { duration: `${part.seconds}s` })}
      paragraphs={part.text.split(/\n{2,}/).filter((paragraph) => paragraph.trim() !== '')}
      open={open}
      onOpenChange={setOpen}
    />
  );
};

/** What the agent is doing, for a queued message's "after its current step": the tool call first. */
const doingOf = (tool: ToolCall | null, session: SessionView, live: LiveSession): string => {
  if (tool !== null) {
    return tool.label;
  }
  if (session.state === 'waiting') {
    return 'waiting on its agents';
  }
  return { thinking: 'thinking', writing: 'writing', null: 'working' }[live.activity ?? 'null'];
};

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
      agent={agent}
      step={`${doing}, ${formatElapsed(now - (tool?.startedAt ?? startedAt))}`}
      canForceSend={tool !== null && !item.interrupting}
      onForceSend={() => onForceSend(item)}
      held={session.pause !== 'none'}
      fill={compact}
    />
  );
};

/**
 * One session's chat: your messages, the agent's narration and answers, thinking, notices, and a
 * card for each agent it dispatched where the dispatch happened. A message you sent while the
 * agent was busy waits at the foot as a queued bubble with Force send.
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
}: SessionStreamProps): ReactElement => {
  const live = useLiveSession(store, session.id);
  const transcript = useTranscript(session.id, awaitsSettle(live));
  const active = session.state !== 'idle' || live.open;
  const entries = useMemo(
    () =>
      assembleTranscript({
        messages: transcript.data?.messages ?? [],
        live,
        children: tree.filter((entry) => entry.parentSessionId === session.id),
        active,
        senderName: (sessionId) => {
          const sender = tree.find((entry) => entry.id === sessionId);
          return sender === undefined ? 'Agent' : agentName(sender);
        },
      }),
    [transcript.data, live, tree, session.id, active, agentName],
  );
  const stepTool = useMemo(
    () => openTool(toolCalls(transcript.data?.messages ?? [], live), active),
    [active, transcript.data, live],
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
      case 'interim': {
        const line = (
          <InterimLine key={part.key}>
            <span className="whitespace-pre-line">{part.text}</span>
          </InterimLine>
        );
        return compact ? (
          <Folded
            key={part.key}
            icon={<span aria-hidden="true">↳</span>}
            name="Said"
            text={part.text}
          >
            {line}
          </Folded>
        ) : (
          line
        );
      }
      case 'final': {
        const answer = (
          <FinalAnswer
            key={part.key}
            source={part.text}
            streaming={part.streaming}
            {...(part.stats === undefined
              ? {}
              : {
                  duration: formatCallTime(part.stats.durationMs),
                  tokens: part.stats.tokens,
                })}
          />
        );
        return compact ? (
          <Folded
            key={part.key}
            icon={<Icon name="check" size={14} className="text-ok" />}
            name={part.streaming ? 'Answering' : 'Answer'}
            text={part.text}
            {...(part.stats === undefined
              ? {}
              : { trailing: formatCallTime(part.stats.durationMs) })}
          >
            {answer}
          </Folded>
        ) : (
          answer
        );
      }
      case 'tool':
        return <ToolPart key={part.key} call={part.call} active={active} />;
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
        if (child === undefined) {
          // the session is not in the tree (yet): the call stays a plain row
          return part.call === undefined ? (
            <span key={part.key} />
          ) : (
            <ToolPart key={part.key} call={part.call} active={active} />
          );
        }
        return (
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
          'mx-auto grid w-full max-w-[820px] grid-cols-[minmax(0,1fr)] content-start',
          compact ? 'gap-0.5 px-3 pt-2 pb-4' : 'gap-3.5 px-6 pt-5 pb-7',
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
        {entries.map((entry) => {
          // the pane follows one agent, named in its breadcrumb: its turns are one flat list of
          // rows with the messages it got, not a header per turn
          if (entry.kind !== 'user' && compact) {
            return <Fragment key={entry.key}>{entry.parts.map(renderPart)}</Fragment>;
          }
          if (entry.kind !== 'user') {
            return (
              <AgentMessage key={entry.key} name={name}>
                {entry.parts.map(renderPart)}
              </AgentMessage>
            );
          }
          const who = entry.undelivered ? `${entry.who} · not delivered` : entry.who;
          const message = (
            <UserMessage
              key={entry.key}
              source={entry.text}
              who={who}
              whoTip={entry.whoTip}
              undelivered={entry.undelivered}
              fill={compact}
            />
          );
          return compact ? (
            <Folded
              key={entry.key}
              icon={<Icon name="user" size={14} />}
              name={who}
              text={entry.text}
            >
              {message}
            </Folded>
          ) : (
            message
          );
        })}
        {live.queued.map((item) => (
          <Queued
            key={item.key}
            item={item}
            session={session}
            live={live}
            agent={name}
            compact={compact}
            tool={stepTool}
            onForceSend={onForceSend}
          />
        ))}
        {transcript.isSuccess && entries.length === 0 && live.queued.length === 0 ? (
          <p className="m-0 text-ui text-dim">No messages yet.</p>
        ) : null}
      </div>
    </div>
  );
};
