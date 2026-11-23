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
import type { ArtifactMark } from '../api/types';
import { MarkBadge } from './Atoms';
import { SessionPicker } from './SessionPicker';

export type SideTab = 'chat' | 'marks';

interface ChatSideProps {
  readonly source: MarkSource;
  readonly totalMarks: number;
  readonly unsentMarks: number;
  /** The Marks tab's body. */
  readonly marksPanel: ReactNode;
  /** What the strip above the composer says about the marks that will go; shown with unsent marks. */
  readonly strip: ReactNode;
  /** Shown above the conversation on the Chat tab (an empty board's capability text and starters). */
  readonly intro?: ReactNode;
  readonly tab: SideTab;
  readonly onTab: (tab: SideTab) => void;
  readonly sessions: ReadonlyArray<SessionView>;
  readonly madeBySessionId: string | null;
  readonly sessionId: string | null;
  readonly onPickSession: (id: string) => void;
  readonly open: OpenSession;
  readonly store: LiveStore;
  readonly actions: SessionActions;
  readonly agentName: (session: SessionView) => string;
  readonly projectName: (session: SessionView) => string;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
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
  readonly agentName: (session: SessionView) => string;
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
      agentName={agentName}
      selectedAgentId={session.id}
      onSelectAgent={() => undefined}
      onForceSend={(item) => actions.forceSend(session.id, item)}
    />
  );
};

/**
 * The right panel (docs/mockups/artifacts.html): the session to chat with, the Chat and Marks
 * tabs, and the composer. Marks not yet sent go with the next message to whichever session is
 * picked: the composer passes the artifact's id and the hub appends them.
 */
export const ChatSide = ({
  source,
  totalMarks,
  unsentMarks,
  marksPanel,
  strip,
  intro,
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
}: ChatSideProps): ReactElement => {
  const { session } = open;
  const live = useLiveSession(store, sessionId);
  const name = session === undefined ? 'the agent' : agentName(session);
  const active = session !== undefined && (actions.busy(session.id) || live.open);

  let blocked: string | null = null;
  if (sessionId === null) {
    blocked = 'Pick a session to chat with.';
  } else if (session === undefined) {
    blocked = 'The session is still loading.';
  }

  const send = (): void => {
    if (
      session !== undefined &&
      actions.send(session.id, draft, undefined, unsentMarks > 0 ? source : undefined)
    ) {
      onDraftChange('');
    }
  };

  const tabs: ReadonlyArray<{ id: SideTab; label: string }> = [
    { id: 'chat', label: 'Chat' },
    { id: 'marks', label: 'Marks' },
  ];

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
      <div role="tablist" aria-label="Chat and marks" className="flex border-b border-line px-2">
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
                {unsentMarks > 0 ? (
                  <span className="text-small text-mark">{unsentMarks} not sent</span>
                ) : null}
              </>
            ) : null}
          </button>
        ))}
      </div>
      {tab === 'marks' ? (
        marksPanel
      ) : (
        <>
          {intro}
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
          <div
            role="status"
            className="mx-3 flex flex-wrap items-center gap-1.5 rounded-control bg-mark-soft px-[9px] py-[7px] text-label text-prose ring-1 ring-mark-edge ring-inset"
          >
            {strip}
          </div>
        )}
        {actions.problem === null ? null : (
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
            blockedReason={
              blocked === null && draft.trim() === '' ? 'Write a message first.' : blocked
            }
            {...(active ? { onStop: () => actions.stop(session.id) } : {})}
            stopLabel="Stop"
          />
        </div>
      </div>
    </>
  );
};

interface UnsentStripProps {
  readonly marks: ReadonlyArray<ArtifactMark>;
  readonly version: number;
  readonly onSelectMark: (id: number) => void;
  readonly onTab: (tab: SideTab) => void;
}

/** One artifact's unsent marks as badges, with how many go and the version they were made on. */
export const UnsentStrip = ({
  marks,
  version,
  onSelectMark,
  onTab,
}: UnsentStripProps): ReactElement => {
  const unsent = marks.filter((mark) => mark.sentAt === null);
  return (
    <>
      <span className="inline-flex gap-1">
        {unsent.map((mark) => (
          <button
            key={mark.id}
            type="button"
            title={`Show mark ${mark.number}`}
            aria-label={`Show mark ${mark.number}`}
            onClick={() => {
              onSelectMark(mark.id);
              onTab('marks');
            }}
            className="cursor-pointer rounded-[10px] border-0 bg-transparent p-0"
          >
            <MarkBadge number={mark.number} />
          </button>
        ))}
      </span>
      <b className="font-medium">
        {unsent.length} {unsent.length === 1 ? 'mark' : 'marks'} will be attached
      </b>
      {unsent.some((mark) => mark.version < version) ? (
        <span className="ml-auto text-small text-dim">
          made on v{Math.min(...unsent.map((mark) => mark.version))}
        </span>
      ) : null}
    </>
  );
};
