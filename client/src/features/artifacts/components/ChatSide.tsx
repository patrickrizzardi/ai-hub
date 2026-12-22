import type { ReactElement, ReactNode } from 'react';

import { Composer } from '@/components/ui/Composer';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import type { OpenSession } from '../../sessions/useOpenSession';
import { SessionStream } from '../../sessions/components/SessionStream';
import type { LiveStore } from '../../sessions/logic/liveStore';
import { useLiveSession } from '../../sessions/logic/liveStore';
import type { MarkSource, SessionActions } from '../../sessions/useSessionActions';
import type { SessionView } from '../../sessions/api/types';
import type { StuckComposer } from '../../sessions/walkthroughs/useStuckComposer';
import { useStuckComposer } from '../../sessions/walkthroughs/useStuckComposer';
import type { ArtifactMark } from '../api/types';
import { changeCountsOf, marksSentTextOf } from '../logic/marks';
import type { NameLookup } from '../logic/nameLookup';
import { nameOf, nameText } from '../logic/nameLookup';
import { clockTime } from '../share/logic/expiry';
import { useMarkSend } from '../useMarkSend';
import { SessionPicker } from './SessionPicker';
import { SentLine, UnsentStrip } from './UnsentStrip';

export type SideTab = 'chat' | 'marks' | 'share';

interface ChatSideProps {
  readonly source: MarkSource;
  readonly totalMarks: number;
  readonly outsideMarks: number;
  readonly unsentMarks: number;
  readonly marks: ReadonlyArray<ArtifactMark>;
  readonly onSelectMark: (frameId: string, markId: number) => void;
  /** The Marks tab's body. */
  readonly marksPanel: ReactNode;
  readonly tab: SideTab;
  readonly onTab: (tab: SideTab) => void;
  readonly sessions: ReadonlyArray<SessionView>;
  readonly madeBySessionId: string | null;
  readonly sessionId: string | null;
  readonly onPickSession: (id: string) => void;
  readonly open: OpenSession;
  readonly store: LiveStore;
  readonly actions: SessionActions;
  readonly agentName: (session: SessionView) => NameLookup;
  readonly projectName: (session: SessionView) => NameLookup;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly share: { readonly tag: ReactNode; readonly panel: ReactNode } | null;
}

const waitingBody = (sessionId: string | null, failure: string | null): ReactElement | string => {
  if (sessionId === null) {
    return 'No session to chat with yet. Pick one above.';
  }
  if (failure === null) {
    return (
      <span role="status" className="flex items-center gap-2">
        <Spinner size={13} label="Loading the chat…" />
        Loading the chat…
      </span>
    );
  }
  return (
    <InlineNotice tone="warn" boxed>
      The session could not be opened: {failure}
    </InlineNotice>
  );
};

/** Why there is no chat to show yet: nothing picked, still loading, or the session would not open. */
const Waiting = ({
  sessionId,
  failure,
}: {
  readonly sessionId: string | null;
  readonly failure: string | null;
}): ReactElement => (
  <div className="grid flex-1 content-start gap-2 p-4 text-ui text-dim">
    {waitingBody(sessionId, failure)}
  </div>
);

/** The picked session's conversation, or what it waits for. */
const Transcript = ({
  sessionId,
  open,
  store,
  actions,
  agentName,
}: {
  readonly sessionId: string | null;
  readonly open: OpenSession;
  readonly store: LiveStore;
  readonly actions: SessionActions;
  readonly agentName: (session: SessionView) => NameLookup;
}): ReactElement => {
  const { session, entries } = open;
  if (session === undefined || entries === undefined) {
    return <Waiting sessionId={sessionId} failure={open.failure} />;
  }
  return (
    <SessionStream
      key={session.id}
      session={session}
      tree={entries}
      store={store}
      agentName={(sender) => nameText(agentName(sender), 'agent')}
      selectedAgentId={session.id}
      onSelectAgent={() => undefined}
      onForceSend={(item) => actions.forceSend(session.id, item)}
    />
  );
};

const sendDraft = ({
  actions,
  sessionId,
  draft,
  stuck,
  source,
}: {
  readonly actions: SessionActions;
  readonly sessionId: string;
  readonly draft: string;
  readonly stuck: StuckComposer;
  readonly source: MarkSource | undefined;
}): boolean =>
  stuck.active
    ? stuck.send(actions, draft, undefined)
    : actions.send(sessionId, draft, undefined, source);

const composerBlock = (
  blocked: string | null,
  draft: string,
  stuckNoted: boolean,
): string | null =>
  blocked === null && draft.trim() === '' && !stuckNoted ? 'Write a message first.' : blocked;

/**
 * The right panel (docs/mockups/artifacts.html): the session to chat with, the Chat and Marks
 * tabs, and the composer. Every message passes the artifact's id: the hub follows the chat's
 * hand-off chain with it (and starts a fresh session when the chain has ended) and appends the
 * marks not yet sent.
 */
export const ChatSide = ({
  source,
  totalMarks,
  outsideMarks,
  unsentMarks,
  marks,
  onSelectMark,
  marksPanel,
  tab,
  onTab,
  sessions,
  madeBySessionId,
  sessionId,
  onPickSession,
  open,
  store,
  actions,
  agentName,
  projectName,
  draft,
  onDraftChange,
  share,
}: ChatSideProps): ReactElement => {
  const { session } = open;
  const live = useLiveSession(store, sessionId);
  const name = session === undefined ? 'the agent' : (nameOf(agentName(session)) ?? 'the agent');
  const active = session !== undefined && (actions.busy(session.id) || live.open);

  let blocked: string | null = null;
  if (sessionId === null) {
    blocked = 'Pick a session to chat with.';
  } else if (session === undefined) {
    blocked = 'The session is still loading.';
  }

  let marksBlocked = blocked;
  if (sessionId === null) {
    marksBlocked = 'Pick a session above to send them to.';
  }
  const stuck = useStuckComposer(sessionId ?? '');
  const send = (): void => {
    if (
      session !== undefined &&
      sendDraft({ actions, sessionId: session.id, draft, stuck, source })
    ) {
      onDraftChange('');
    }
  };
  const waiting = changeCountsOf(marks);
  const markSend = useMarkSend(waiting, actions.problem);
  const sendMarks = (): void => {
    if (
      session !== undefined &&
      actions.send(session.id, '', undefined, {
        ...source,
        shownWithNoText: marksSentTextOf(waiting),
      })
    ) {
      markSend.start(waiting, actions.busy(session.id));
    }
  };

  const tabs: ReadonlyArray<{ id: SideTab; label: string }> = [
    { id: 'chat', label: 'Chat' },
    { id: 'marks', label: 'Marks' },
    ...(share === null ? [] : [{ id: 'share' as const, label: 'Share' }]),
  ];

  const tablist = (
    <div
      role="tablist"
      aria-label="Chat, marks and sharing"
      className="flex border-b border-line px-2"
    >
      {tabs.map((entry) => (
        <button
          key={entry.id}
          type="button"
          role="tab"
          aria-selected={tab === entry.id}
          onClick={() => onTab(entry.id)}
          className={cx(
            'inline-flex cursor-pointer items-center gap-1.5 border-0 px-3 py-2.5 text-ui font-medium',
            tab === entry.id
              ? 'bg-hover text-fg shadow-[inset_0_-2px_0_var(--color-acc)]'
              : 'bg-transparent text-dim hover:text-fg',
          )}
        >
          {entry.id === 'chat' ? <Icon name="chat" size={13} /> : null}
          {entry.label}
          {entry.id === 'marks' ? (
            <>
              <em className="font-mono text-small text-dim not-italic">{totalMarks}</em>
              {outsideMarks > 0 ? (
                <span className="rounded-chip px-[5px] py-px font-mono text-small text-mark-ext ring-1 ring-mark-ext-edge ring-inset">
                  {outsideMarks} out
                </span>
              ) : null}
              {unsentMarks > 0 ? (
                <span className="text-small text-mark">{unsentMarks} not sent</span>
              ) : null}
            </>
          ) : null}
          {entry.id === 'share' ? share?.tag : null}
        </button>
      ))}
    </div>
  );

  if (tab === 'share' && share !== null) {
    return (
      <>
        {tablist}
        {share.panel}
      </>
    );
  }

  return (
    <>
      <SessionPicker
        sessions={sessions}
        madeBy={madeBySessionId}
        value={sessionId}
        onChange={onPickSession}
        agentName={agentName}
        projectName={projectName}
      />
      {tablist}
      {tab === 'marks' ? (
        marksPanel
      ) : (
        <>
          <Transcript
            sessionId={sessionId}
            open={open}
            store={store}
            actions={actions}
            agentName={agentName}
          />
        </>
      )}
      <div className="grid flex-none gap-2 border-t border-line pt-2.5">
        {unsentMarks === 0 ? null : (
          <UnsentStrip
            marks={marks}
            onSelectMark={onSelectMark}
            send={{
              sending: markSend.sending,
              failure: markSend.failure,
              blockedReason: marksBlocked,
              agentName: session === undefined ? null : name,
              typing: draft.trim() !== '',
              onSend: sendMarks,
            }}
          />
        )}
        {markSend.sent === null ? null : (
          <SentLine
            counts={markSend.sent.counts}
            agentName={name}
            at={clockTime(markSend.sent.at)}
            queued={markSend.sent.queued}
          />
        )}
        {actions.problem === null || unsentMarks > 0 ? null : (
          <div className="mx-3">
            <InlineNotice tone="warn" boxed>
              {actions.problem}
            </InlineNotice>
          </div>
        )}
        <div className="px-3 pb-3">
          <Composer
            variant="panel"
            label={`Message ${name}`}
            placeholder={`Message ${name}…`}
            value={draft}
            onValueChange={onDraftChange}
            onSend={send}
            attachments={stuck.slot(null)}
            hasAttachments={stuck.active}
            blockedReason={composerBlock(blocked, draft, stuck.active)}
            {...(active ? { onStop: () => actions.stop(session.id) } : {})}
            stopLabel="Stop"
          />
        </div>
      </div>
    </>
  );
};
