import type { ReactElement, RefCallback } from 'react';
import { createContext, memo, Profiler, useContext, useMemo, useSyncExternalStore } from 'react';

import { AgentName, InterimLine, Narration } from '@/components/ui/AgentMessage';
import { DispatchCard } from '@/components/ui/DispatchCard';
import { EventRow } from '@/components/ui/EventRow';
import { FinalAnswer } from '@/components/ui/FinalAnswer';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { NoteTag } from '@/components/ui/NoteTag';
import { QuestionCard } from '@/components/ui/QuestionCard';
import type { QuestionStatus } from '@/components/ui/QuestionCard';
import { ThinkingEvent } from '@/components/ui/ThinkingEvent';
import { ToolEvent, ToolOutput, ToolReply } from '@/components/ui/ToolEvent';
import { UserMessage } from '@/components/ui/UserMessage';
import { assertNever } from '@/lib/assertNever';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { formatCallTime, formatUsdMicros } from '@/lib/duration';

import { ArtifactLinkCards } from '../../artifacts/components/ArtifactLinkCards';
import { useTranscript } from '../api/queries';
import { useAnswerQuestion } from '../api/questions';
import type { SessionTreeEntry } from '../api/types';
import { splitHubBlocks } from '../logic/hubBlocks';
import { awaitsSettle } from '../logic/live';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import type { OpenRows } from '../logic/openRows';
import {
  agentStatus,
  clockOf,
  contextLabel,
  contextOf,
  descendants,
  previewOf,
  stepLine,
} from '../logic/present';
import type { Lead, Row } from '../logic/rows';
import { sameRow } from '../logic/rows';
import { shareRefusal } from '../logic/sharedMedia';
import type { ToolCall } from '../logic/tools';
import { isOpen, isReplyTool, openTool, replySections, toolCalls, toolWords } from '../logic/tools';
import type { Part } from '../logic/transcript';
import { isFromOwner } from '../logic/transcript';
import { DispatchLine } from './DispatchLine';
import { MessageAttachments } from './MessageAttachments';
import { ShareRefusal } from './ShareRefusal';
import { TurnRow } from './TurnRow';
import { AgentFiles } from './FileList';
import { AgentImages, baseName } from './ImageSet';
import { SuggestionBlock, useObserverSuggestions } from './SuggestionBlock';
import { FooterReactions, ReactableItems, ReactableText } from '../reactions/ReactableText';
import { ReactionBubble } from '../reactions/ReactionBubble';
import { ReactionStatus } from '../reactions/ReactionFooter';

/** The stream's record of which rows are open; see `OpenRows`. */
export const OpenRowsContext = createContext<OpenRows | null>(null);

/** Whether the row is open, and the way to change it; the state outlives the row being mounted. */
const useRowOpen = (key: string): readonly [boolean, (open: boolean) => void] => {
  const rows = useContext(OpenRowsContext);
  if (rows === null) {
    throw new Error('A folding row is drawn outside a session stream');
  }
  const open = useSyncExternalStore(rows.subscribe, () => rows.isOpen(key));
  return [open, (next) => rows.setOpen(key, next)];
};

/** A dispatch card for one session below this one, kept current by its pushed row. */
const CardFor = ({
  rowKey,
  compact,
  child,
  tree,
  store,
  name,
  selected,
  onSelect,
}: {
  readonly rowKey: string;
  readonly compact: boolean;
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
  const [open, setOpen] = useRowOpen(rowKey);
  const task = child.title ?? 'Untitled session';
  const status = agentStatus(child);
  const elapsed = clockOf(child, now);
  const cost = formatUsdMicros(child.subtreeCostMicros);
  const card = (
    <DispatchCard
      agent={name}
      task={task}
      status={status}
      step={tool === null ? stepLine(child, now, live, runningChildren) : `▸ ${tool.label}`}
      steps={calls.length}
      elapsed={elapsed}
      {...(below > 0 ? { subAgents: below } : {})}
      cost={cost}
      {...contextProp(contextOf(child, live))}
      selected={selected}
      onSelect={onSelect}
    />
  );
  return compact ? (
    card
  ) : (
    <DispatchLine
      agent={name}
      task={task}
      status={status}
      steps={calls.length}
      elapsed={elapsed}
      cost={cost}
      open={open}
      onOpenChange={setOpen}
    >
      {card}
    </DispatchLine>
  );
};

const contextProp = (fill: ReturnType<typeof contextOf>): { context?: string } =>
  fill === null ? {} : { context: contextLabel(fill) };

/**
 * A fold: a message, an answer or a line of narration as one collapsed row, its first line as the
 * preview, opening to the whole thing. The agent pane is narrow and follows several agents, so
 * everything starts folded there; in the main chat, messages from other agents and the hub do too.
 */
const Folded = ({
  rowKey,
  icon,
  name,
  text,
  trailing,
  children,
}: {
  readonly rowKey: string;
  readonly icon: ReactElement;
  readonly name: string;
  readonly text: string;
  readonly trailing?: string;
  readonly children: ReactElement;
}): ReactElement => {
  const [open, setOpen] = useRowOpen(rowKey);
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
  rowKey,
  call,
  active,
}: {
  readonly rowKey: string;
  readonly call: ToolCall;
  /** The agent is working, so a call with no result yet is still running. */
  readonly active: boolean;
}): ReactElement => {
  const [open, setOpen] = useRowOpen(rowKey);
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
      {...(running && call.typing !== undefined ? { typing: call.typing } : {})}
    >
      {output}
    </ToolEvent>
  );
};

/** A tool call's row; an observer's suggest call is the teal block of the words it sent. */
const ToolRow = ({
  rowKey,
  call,
  active,
  onSelectAgent,
}: {
  readonly rowKey: string;
  readonly call: ToolCall;
  readonly active: boolean;
  readonly onSelectAgent: (id: string) => void;
}): ReactElement => {
  const suggestions = useObserverSuggestions();
  const info = suggestions?.infoOf(call.id);
  return info === undefined ? (
    <ToolPart rowKey={rowKey} call={call} active={active} />
  ) : (
    <SuggestionBlock
      info={info}
      card={suggestions?.cardOf(info.targetSessionId) ?? null}
      onSelectAgent={onSelectAgent}
    />
  );
};

/** A time of day as the card's corner shows it: "14:02". */
const clockTime = (iso: string | null): string => {
  const at = iso === null ? Number.NaN : Date.parse(iso);
  if (Number.isNaN(at)) {
    return '';
  }
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

const closedReasons = {
  expired: 'The agent stopped waiting before you answered: its time limit ran out.',
  ended: 'The agent stopped waiting before you answered: its run ended.',
} as const;

/** A question the agent asked you, as its card: the form while it is open, one line once it is not. */
const QuestionPart = ({
  part: { question },
}: {
  readonly part: Extract<Part, { kind: 'question' }>;
}): ReactElement => {
  const answer = useAnswerQuestion();
  const at = clockTime(question.closedAt);
  let status: QuestionStatus = { state: 'open' };
  if (question.state === 'answered' && question.answer !== null) {
    status = { state: 'answered', at, ...question.answer };
  } else if (question.state === 'expired' || question.state === 'ended') {
    status = { state: 'closed', at, reason: closedReasons[question.state] };
  }
  return (
    <QuestionCard
      agent={question.agentName}
      kind={question.kind}
      question={question.text}
      options={question.options}
      status={status}
      onSubmit={(pick) => answer.mutate({ question, picked: [...pick.picked], text: pick.text })}
      pending={answer.isPending}
      error={answer.error?.message ?? null}
    />
  );
};

const ThinkingPart = ({
  rowKey,
  part,
}: {
  readonly rowKey: string;
  readonly part: Extract<Part, { kind: 'thinking' }>;
}): ReactElement => {
  const [open, setOpen] = useRowOpen(rowKey);
  return (
    <ThinkingEvent
      {...(part.seconds === undefined ? {} : { duration: `${part.seconds}s` })}
      paragraphs={part.text.split(/\n{2,}/).filter((paragraph) => paragraph.trim() !== '')}
      open={open}
      onOpenChange={setOpen}
    />
  );
};

export interface StreamRowProps {
  readonly row: Row;
  /** The narrow agent pane: your bubbles take the column's width and messages fold. */
  readonly compact: boolean;
  /** The agent is working, so a tool call with no result yet is still running. */
  readonly active: boolean;
  /** The agent's name, over each of its turns. */
  readonly name: string;
  readonly store: LiveStore;
  /** For a dispatch row: the session it created, that session's name, and the tree it sits in. */
  readonly child: SessionTreeEntry | undefined;
  readonly childName: string;
  readonly tree: ReadonlyArray<SessionTreeEntry> | undefined;
  readonly selected: boolean;
  readonly onSelectAgent: (id: string) => void;
  readonly onToggleTurn: (key: string, open: boolean) => void;
  /** Reports the row's element to the window, which measures it. */
  readonly measure: RefCallback<HTMLDivElement>;
  /** Told each time this row renders; for profiling and tests. */
  readonly onRender: ((key: string) => void) | undefined;
}

const ToolWithRefusal = ({
  rowKey,
  call,
  active,
  agentName,
  onSelectAgent,
}: {
  readonly rowKey: string;
  readonly call: ToolCall;
  readonly active: boolean;
  readonly agentName: string;
  readonly onSelectAgent: (id: string) => void;
}): ReactElement => {
  const refusal = shareRefusal(call);
  return (
    <>
      <ToolRow rowKey={rowKey} call={call} active={active} onSelectAgent={onSelectAgent} />
      {refusal === null ? null : <ShareRefusal refusal={refusal} agentName={agentName} />}
    </>
  );
};

const InterimPart = ({
  part,
  row,
  compact,
}: {
  readonly part: Extract<Part, { kind: 'interim' }>;
  readonly row: Row;
  readonly compact: boolean;
}): ReactElement => {
  const line = (
    <ReactableText
      target={
        part.id === undefined || part.writing === true ? null : { kind: 'message', id: part.id }
      }
    >
      <Narration source={part.text} writing={part.writing === true} />
      <ArtifactLinkCards text={part.text} />
    </ReactableText>
  );
  return compact ? (
    <Folded rowKey={row.key} icon={<span aria-hidden="true">↳</span>} name="Said" text={part.text}>
      {line}
    </Folded>
  ) : (
    line
  );
};

const FinalPart = ({
  part,
  row,
  compact,
}: {
  readonly part: Extract<Part, { kind: 'final' }>;
  readonly row: Row;
  readonly compact: boolean;
}): ReactElement => {
  const answer = (
    <>
      <FinalAnswer
        source={part.text}
        {...(part.stats === undefined
          ? {}
          : { duration: formatCallTime(part.stats.durationMs), tokens: part.stats.tokens })}
        {...(part.id === undefined
          ? {}
          : {
              reactions: <FooterReactions target={{ kind: 'message', id: part.id }} />,
              reactionStatus: <ReactionStatus target={{ kind: 'message', id: part.id }} />,
            })}
      />
      <ArtifactLinkCards text={part.text} />
    </>
  );
  return compact ? (
    <Folded
      rowKey={row.key}
      icon={<Icon name="check" size={14} className="text-ok" />}
      name="Answer"
      text={part.text}
      {...(part.stats === undefined ? {} : { trailing: formatCallTime(part.stats.durationMs) })}
    >
      {answer}
    </Folded>
  ) : (
    answer
  );
};

const partBody = (
  part: Part,
  {
    row,
    compact,
    active,
    name,
    child,
    childName,
    tree,
    store,
    selected,
    onSelectAgent,
  }: StreamRowProps,
): ReactElement => {
  switch (part.kind) {
    case 'interim':
      return <InterimPart part={part} row={row} compact={compact} />;
    case 'final':
      return <FinalPart part={part} row={row} compact={compact} />;
    case 'tool':
      return (
        <ToolWithRefusal
          rowKey={row.key}
          call={part.call}
          active={active}
          agentName={name}
          onSelectAgent={onSelectAgent}
        />
      );
    case 'cut':
      return (
        <InterimLine>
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
      return <ThinkingPart rowKey={row.key} part={part} />;
    case 'images':
      return (
        <>
          <AgentImages images={part.images} />
          <ReactableItems
            kind="image"
            items={part.images.map((image) => ({ id: image.id, name: baseName(image.name) }))}
          />
        </>
      );
    case 'files':
      return (
        <>
          <AgentFiles files={part.files} />
          <ReactableItems
            kind="file"
            items={part.files.map((file) => ({ id: file.id, name: file.name }))}
          />
        </>
      );
    case 'question':
      return <QuestionPart part={part} />;
    case 'notice':
      return (
        <div className="pl-6">
          <InlineNotice tone={part.tone === 'warn' ? 'warn' : 'info'} boxed>
            {part.text}
          </InlineNotice>
        </div>
      );
    case 'dispatch': {
      if (child === undefined || tree === undefined) {
        // the session is not in the tree (yet): the call stays a plain row
        return part.call === undefined ? (
          <span />
        ) : (
          <ToolPart rowKey={row.key} call={part.call} active={active} />
        );
      }
      return (
        <CardFor
          rowKey={row.key}
          compact={compact}
          child={child}
          tree={tree}
          store={store}
          name={childName}
          selected={selected}
          onSelect={() => onSelectAgent(child.id)}
        />
      );
    }
    default:
      return assertNever(part);
  }
};

const bodyOf = (props: StreamRowProps): ReactElement => {
  const { row, compact, name } = props;
  if (row.kind === 'turn') {
    return (
      <TurnRow
        turn={row.turn}
        open={row.open}
        onOpenChange={(open) => props.onToggleTurn(row.key, open)}
      />
    );
  }
  if (row.kind === 'head') {
    return <AgentName name={name} />;
  }
  if (row.kind === 'part') {
    return partBody(row.part, props);
  }
  const { entry } = row;
  if (entry.reaction !== undefined) {
    return <ReactionBubble note={entry.reaction} sentAt={entry.sentAt} fill={compact} />;
  }
  const who = entry.undelivered ? `${entry.who} · not delivered` : entry.who;
  const { typed, blocks } = isFromOwner(entry)
    ? splitHubBlocks(entry.text)
    : { typed: entry.text, blocks: [] };
  const attached = entry.images.length + entry.files.length;
  const message =
    typed === '' && attached === 0 && blocks.length > 0 ? null : (
      <>
        <UserMessage
          source={typed}
          who={who}
          whoTip={entry.whoTip}
          undelivered={entry.undelivered}
          fill={compact}
          {...(attached === 0
            ? {}
            : {
                attachments: <MessageAttachments images={entry.images} files={entry.files} />,
              })}
        />
        <ArtifactLinkCards text={typed} align="end" />
      </>
    );
  const attachedNoun = ((): string => {
    if (entry.files.length === 0) return 'image';
    return entry.images.length === 0 ? 'file' : 'attachment';
  })();
  const preview =
    typed.trim() === '' && attached > 0
      ? `${attached} ${attached === 1 ? attachedNoun : `${attachedNoun}s`}`
      : typed;
  const folded =
    message !== null && (compact || !isFromOwner(entry)) ? (
      <Folded rowKey={row.key} icon={<Icon name="user" size={14} />} name={who} text={preview}>
        {message}
      </Folded>
    ) : (
      message
    );
  if (blocks.length === 0) {
    return folded ?? <></>;
  }
  return (
    <>
      {folded}
      {blocks.map((block, position) => (
        <Folded
          key={`${block.tag}-${position}`}
          rowKey={`${row.key}/hub-block-${position}`}
          icon={<Icon name="hub" size={14} />}
          name={`Hub added · ${block.tag}`}
          text={block.text}
        >
          <UserMessage source={block.text} who="Hub" whoTip="The hub added this to your message." />
        </Folded>
      ))}
    </>
  );
};

/** The space above a row, as `gapAbove` counts it. */
const leadClass = (lead: Lead, compact: boolean): string => {
  if (lead === 'first') {
    return '';
  }
  if (compact) {
    return 'pt-0.5';
  }
  return lead === 'entry' ? 'pt-3.5' : 'pt-1.5';
};

const StreamRowView = (props: StreamRowProps): ReactElement => {
  const { row, compact, measure, onRender } = props;
  const slot = (
    <div
      ref={measure}
      data-row-key={row.key}
      className={cx(
        'grid min-w-0 grid-cols-[minmax(0,1fr)] rounded-control transition-shadow duration-400 data-flash:shadow-flash',
        leadClass(row.lead, compact),
      )}
    >
      {bodyOf(props)}
    </div>
  );
  return onRender === undefined ? (
    slot
  ) : (
    <Profiler id={row.key} onRender={() => onRender(row.key)}>
      {slot}
    </Profiler>
  );
};

/**
 * Every prop but the row by identity, the row by what it holds: the assembly makes new objects for
 * every part on each live delta, so a row of the chat is skipped unless its own content changed.
 */
const sameProps = (before: StreamRowProps, after: StreamRowProps): boolean => {
  if (!sameRow(before.row, after.row)) {
    return false;
  }
  return (Object.keys(after) as Array<keyof StreamRowProps>).every(
    (key) => key === 'row' || Object.is(before[key], after[key]),
  );
};

/** One row of the chat: its content, its measured slot, and a render only when its content changed. */
export const StreamRow = memo(StreamRowView, sameProps);
