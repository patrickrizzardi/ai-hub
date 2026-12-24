import type { DragEvent, ReactElement } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Composer } from '@/components/ui/Composer';
import { InlineNotice } from '@/components/ui/InlineNotice';

import type { Agent } from '../../library/api/types';
import type { SessionTreeEntry, SessionView } from '../api/types';
import type { JumpTarget } from '../logic/media';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import { contextLabel, contextOf } from '../logic/present';
import { openTool, toolCalls, toolWords } from '../logic/tools';
import { attachAccept } from '../logic/fileTypes';
import { readyToSend, sendHold } from '../logic/upload';
import { useHandingOffSince } from '../handOffState';
import { useAttachments } from '../useAttachments';
import type { SessionActions } from '../useSessionActions';
import { AttachmentChips } from './AttachmentChips';
import { useStuckComposer } from '../walkthroughs/useStuckComposer';
import { ContentsMenu } from '../contents/ContentsMenu';
import { ContentsOutline } from '../contents/ContentsOutline';
import type { ContentsModel } from '../contents/useContentsModel';
import { ChecklistTray } from '../checklist/ChecklistTray';
import { ContinuedIn, HAND_OFF_HOLD_NOTE, HandedOffNotice } from './HandOffControl';
import { MediaButton } from './MediaButton';
import { MediaViewerProvider } from './MediaViewer/Provider';
import { useSessionMedia } from './MediaViewer/useSessionMedia';
import { SessionArtifactsButton } from './SessionArtifactsButton';
import { SessionPullsButton } from './SessionPullsButton';
import { SessionHeader } from './SessionHeader';
import { SessionAccessRequests } from '../../hostAccess/components/SessionAccessRequests';
import { SessionStream } from './SessionStream';

interface ConversationProps {
  readonly session: SessionView;
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly actions: SessionActions;
  readonly agent: Agent | undefined;
  readonly agentName: (session: SessionView) => string;
  readonly projectName: string;
  /** The agent this session is handed to, for the header's tag. */
  readonly handedToName: string;
  readonly selectedAgentId: string;
  readonly onSelectAgent: (id: string) => void;
  /** Set on the switch to a successor: the session it replaced, which the notice links back to. */
  readonly handedOffFrom: string | null;
  readonly onDismissHandedOff: () => void;
  /**
   * Leaves out the session's header (its title, tags and buttons) for a dock that names the
   * session itself, such as the Editor's chat; the chat, the questions and the box stay.
   */
  readonly bare?: boolean;
}

/** The context fill's words for the header, or null when the session has none. */
const contextTextOf = (
  session: SessionView,
  live: ReturnType<typeof useLiveSession>,
): string | null => {
  const fill = contextOf(session, live);
  return fill === null ? null : contextLabel(fill);
};

/** The name of the tool call running now, or null. */
const openToolNameOf = (live: ReturnType<typeof useLiveSession>): string | null => {
  const runningCall = openTool(toolCalls([], live), true);
  return runningCall === null ? null : toolWords(runningCall).name;
};

/** Whether a drag carries files, as opposed to text or a link. */
const carriesFiles = (event: DragEvent): boolean => [...event.dataTransfer.types].includes('Files');

/**
 * The middle: the session's title and what it is, its chat, and the box to message its agent.
 * Images and files (PDFs, text and code, Word, Excel, PowerPoint) can be attached by the paperclip,
 * by pasting into the box, or by dropping them anywhere on the conversation; every image of the
 * session opens in one viewer.
 */
export const Conversation = ({
  session,
  tree,
  store,
  actions,
  agent,
  agentName,
  projectName,
  handedToName,
  selectedAgentId,
  onSelectAgent,
  handedOffFrom,
  onDismissHandedOff,
  bare = false,
}: ConversationProps): ReactElement => {
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const live = useLiveSession(store, session.id);
  const name = agentName(session);
  const draft = drafts[session.id] ?? '';
  const handingOff = useHandingOffSince(session) !== null;
  const contextText = contextTextOf(session, live);
  const openToolName = openToolNameOf(live);
  const below = tree.filter((entry) => entry.id !== session.id && entry.state !== 'idle').length;

  const attachments = useAttachments();
  const stuck = useStuckComposer(session.id);
  const box = attachments.of(session.id);
  const hold = sendHold(box);
  const sendable = readyToSend(box);
  const hasSendable = stuck.hasSomethingToSend(sendable.images.length + sendable.files.length);
  const blockedReason = handingOff ? HAND_OFF_HOLD_NOTE : hold;
  const [overflow, setOverflow] = useState<string | null>(null);
  const attach = (files: ReadonlyArray<File>): void =>
    setOverflow(attachments.add(session.id, files));

  // uploads a refused send gave back go into this session's box, once: taking them forgets them
  const waiting = actions.returned(session.id);
  const { takeReturned } = actions;
  const { restore } = attachments;
  useEffect(() => {
    if (waiting.images.length + waiting.files.length > 0) {
      restore(session.id, takeReturned(session.id));
    }
  }, [waiting, session.id, takeReturned, restore]);

  const media = useSessionMedia(session.id);
  const sessionName = useCallback(
    (sessionId: string): string | null => {
      const entry = tree.find((held) => held.id === sessionId);
      return entry === undefined ? null : agentName(entry);
    },
    [tree, agentName],
  );
  const [contents, setContents] = useState<ContentsModel | null>(null);
  const jumpRef = useRef<((target: JumpTarget) => boolean) | null>(null);
  const onJump = useCallback((target: JumpTarget) => {
    jumpRef.current?.(target);
  }, []);

  // the whole column takes a drop; the box shows where the files will go
  const [dragged, setDragged] = useState<number | null>(null);
  const depth = useRef(0);
  const dropHandlers = {
    onDragEnter: (event: DragEvent<HTMLDivElement>): void => {
      if (carriesFiles(event)) {
        depth.current += 1;
        setDragged(event.dataTransfer.items.length);
      }
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>): void => {
      if (carriesFiles(event)) {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) {
          setDragged(null);
        }
      }
    },
    onDragOver: (event: DragEvent<HTMLDivElement>): void => {
      if (carriesFiles(event)) {
        event.preventDefault();
      }
    },
    onDrop: (event: DragEvent<HTMLDivElement>): void => {
      if (!carriesFiles(event)) {
        return;
      }
      event.preventDefault();
      depth.current = 0;
      setDragged(null);
      attach([...event.dataTransfer.files]);
    },
  };
  let dropping: string | null = null;
  if (dragged !== null) {
    dropping =
      dragged > 0
        ? `Drop to attach ${dragged} ${dragged === 1 ? 'file' : 'files'}`
        : 'Drop to attach files';
  }

  return (
    <MediaViewerProvider
      images={media.images}
      files={media.files}
      filesLoad={media.filesLoad}
      agentName={name}
      sessionName={sessionName}
      onJump={onJump}
      onSeen={media.markSeen}
    >
      <div className="@container/pane flex min-h-0 flex-1 flex-col" {...dropHandlers}>
        {bare ? null : (
          <SessionHeader
            key={`header-${session.id}`}
            session={session}
            agent={agent}
            agentName={name}
            projectName={projectName}
            agentsRunning={below}
            live={session.state !== 'idle' || live.open}
            handedToName={handedToName}
            contextText={contextText}
            openToolName={openToolName}
            {...(contents === null ? {} : { contents: <ContentsMenu model={contents} /> })}
            {...(media.count === 0
              ? {}
              : { media: <MediaButton count={media.count} unseen={media.unseen} /> })}
            pulls={<SessionPullsButton sessionId={session.id} />}
            artifacts={<SessionArtifactsButton sessionId={session.id} />}
          />
        )}
        {handedOffFrom === null ? null : (
          <HandedOffNotice
            agentName={name}
            earlierId={handedOffFrom}
            onDismiss={onDismissHandedOff}
          />
        )}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <SessionStream
            key={session.id}
            session={session}
            tree={tree}
            store={store}
            agentName={agentName}
            selectedAgentId={selectedAgentId}
            onSelectAgent={onSelectAgent}
            onForceSend={(item) => actions.forceSend(session.id, item)}
            jumpRef={jumpRef}
            onContents={setContents}
          />
          {contents === null ? null : <ContentsOutline model={contents} />}
        </div>
        <SessionAccessRequests sessionId={session.id} />
        {[actions.problem, overflow].map((problem) =>
          problem === null ? null : (
            <div key={problem} className="mx-auto w-full max-w-[760px] flex-none px-4">
              <InlineNotice tone="warn" boxed>
                {problem}
              </InlineNotice>
            </div>
          ),
        )}
        <ChecklistTray key={session.id} sessionId={session.id} />
        {session.replacedBySessionId === null ? (
          <Composer
            label={`Message ${name}`}
            placeholder={
              handingOff
                ? HAND_OFF_HOLD_NOTE
                : `Message ${name}. It reaches the running turn without stopping it.`
            }
            value={draft}
            onValueChange={(next) => setDrafts({ ...drafts, [session.id]: next })}
            onSend={() => {
              if (blockedReason !== null) {
                return;
              }
              const sent = stuck.send(actions, draft, sendable);
              if (sent) {
                stuck.clear();
                attachments.take(session.id);
                setOverflow(null);
                setDrafts({ ...drafts, [session.id]: '' });
              }
            }}
            attach={{ onFiles: attach, accept: attachAccept }}
            attachments={stuck.slot(
              box.length === 0 ? null : (
                <AttachmentChips
                  attachments={box}
                  onRemove={(key) => attachments.remove(session.id, key)}
                  onRetry={(key) => attachments.retry(session.id, key)}
                />
              ),
            )}
            hasAttachments={hasSendable}
            {...(blockedReason === null ? {} : { blockedReason })}
            {...(box.some(
              (attachment) =>
                attachment.phase.kind === 'uploading' || attachment.phase.kind === 'queued',
            )
              ? { sendLabel: 'Uploading…' }
              : {})}
            dropping={dropping}
            dropDetail="Images, PDFs, text and code, Word, Excel, PowerPoint"
            chips={
              <>
                <Badge tone="accent">{name}</Badge>
                {agent === undefined ? null : (
                  <>
                    <Badge>{agent.defaultModel}</Badge>
                    <Badge>effort {agent.defaultEffort}</Badge>
                  </>
                )}
                <Badge>{projectName}</Badge>
              </>
            }
          />
        ) : (
          <ContinuedIn successorId={session.replacedBySessionId} />
        )}
      </div>
    </MediaViewerProvider>
  );
};
