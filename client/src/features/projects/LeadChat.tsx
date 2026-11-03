import type { KeyboardEvent, PointerEvent, ReactElement, ReactNode } from 'react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Composer } from '@/components/ui/Composer';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Tooltip } from '@/components/ui/Tooltip';
import { stateTones } from '@/features/org/running/RunningSide';
import { LEAD_TIP, stateInfo } from '@/features/org/running/runStates';
import { SessionGlyph } from '@/features/org/running/SessionGlyph';
import type { RunningSession } from '@/features/org/running/useRunning';
import { PauseControls } from '@/features/sessions/components/PauseControls';
import { SessionStream } from '@/features/sessions/components/SessionStream';
import { StartPanel } from '@/features/sessions/components/StartPanel';
import type { SessionTreeEntry, SessionView } from '@/features/sessions/api/types';
import type { LiveStore } from '@/features/sessions/logic/liveStore';
import { useLiveSession } from '@/features/sessions/logic/liveStore';
import type { SessionActions } from '@/features/sessions/useSessionActions';
import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';

import type { Project } from '../library/api/types';

/** The selected session as the chat and Activity show it. */
export interface CentreSelection {
  readonly node: RunningSession;
  /** Its freshest row: its tree entry once the lead's tree has loaded. */
  readonly session: SessionView;
  /** From the lead down to this session. */
  readonly chain: ReadonlyArray<RunningSession>;
  readonly model: string | null;
}

/** The Sessions page's address for one session, which opens its whole conversation there. */
export const sessionsLink = (id: string): string => `/sessions?id=${id}`;

/** The link to a session on the Sessions page, as the chat's header and the Activity list show it. */
export const OpenInSessions = ({
  id,
  children,
}: {
  readonly id: string;
  readonly children: string;
}): ReactElement => (
  <Tooltip content="Opens this session on the Sessions page">
    <Link
      to={sessionsLink(id)}
      className="text-label leading-none whitespace-nowrap text-acc no-underline hover:text-acc-2"
    >
      {children}
    </Link>
  </Tooltip>
);

/**
 * Where a session sits in its tree: the sessions above it, back to its lead, each one a button that
 * selects it, then its own name and the start of its id.
 */
export const SessionCrumb = ({
  chain,
  onSelect,
  action,
}: {
  /** The lead first, the session itself last. */
  readonly chain: ReadonlyArray<RunningSession>;
  readonly onSelect: (id: string) => void;
  readonly action?: ReactNode;
}): ReactElement => {
  const self = chain.at(-1);
  return (
    <nav
      aria-label="Where this session sits"
      className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-small leading-[1.4] text-faint"
    >
      {chain.map((node, index) =>
        index === chain.length - 1 ? (
          <b key={node.id} aria-current="page" className="font-medium text-fg">
            {node.agentName}
          </b>
        ) : (
          <Fragment key={node.id}>
            <button
              type="button"
              onClick={() => onSelect(node.id)}
              className="border-0 bg-transparent p-0 text-dim hover:text-fg"
            >
              {node.agentName}
            </button>
            <span aria-hidden="true">›</span>
          </Fragment>
        ),
      )}
      {self === undefined ? null : <span title={self.id}>· session {self.id.slice(0, 8)}</span>}
      {action === undefined ? null : <span className="ml-auto">{action}</span>}
    </nav>
  );
};

/** The chat's own height: never so short that the stream disappears. */
const minHeight = 200;
/** What one arrow-key press on the grip moves, in pixels. */
const keyStep = 24;

/**
 * The bar on the chat's top edge: drag it, or focus it and press the up and down arrows, to give
 * the chat more of the column or the chart more. Hidden where the page stacks, as the chat's
 * height is fixed there.
 */
const ChatGrip = ({
  height,
  maxHeight,
  onResize,
}: {
  readonly height: number;
  readonly maxHeight: number;
  readonly onResize: (height: number) => void;
}): ReactElement => {
  const drag = useRef<{ readonly y: number; readonly height: number } | null>(null);
  const resizeTo = (next: number): void =>
    onResize(clamp(next, minHeight, Math.max(minHeight, maxHeight)));
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current !== null) {
      resizeTo(drag.current.height + drag.current.y - event.clientY);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      resizeTo(height + (event.key === 'ArrowUp' ? keyStep : -keyStep));
    }
  };
  const stop = (): void => {
    drag.current = null;
  };
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the lead chat"
      aria-valuenow={Math.round(height)}
      aria-valuemin={minHeight}
      aria-valuemax={Math.round(Math.max(minHeight, maxHeight))}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        drag.current = { y: event.clientY, height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      className="group absolute inset-x-0 -top-[5px] z-[3] grid h-[9px] cursor-ns-resize touch-none place-items-center focus-visible:outline-1 focus-visible:outline-acc max-[1040px]:hidden"
    >
      <span className="h-[3px] w-10 rounded-chip bg-line-solid group-hover:bg-faint" />
    </div>
  );
};

const CloseChat = ({ onClose }: { readonly onClose: () => void }): ReactElement => (
  <Tooltip content="Close">
    <button
      type="button"
      aria-label="Close the lead chat"
      onClick={onClose}
      className="grid size-[26px] place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-surface-2 hover:text-fg focus-visible:outline-1 focus-visible:outline-acc"
    >
      <Icon name="close" size={14} />
    </button>
  </Tooltip>
);

/** The chat's header row: what it is talking to, then the way to Sessions and the close button. */
const HeadRow = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-center gap-2">{children}</div>
);

const title = 'm-0 text-[15px] leading-[1.25] font-semibold tracking-[-0.01em]';

/** The note over the lead's message box: who reads what you write here. */
const DirectLine = (): ReactElement => (
  <div className="mx-auto w-full max-w-[760px] px-4 pt-2">
    <p className="m-0 flex items-baseline gap-2 rounded-control bg-surface-2 px-2.5 py-1.5 text-label leading-[1.4] text-dim shadow-[inset_2px_0_0_var(--color-acc)]">
      <Tooltip content={LEAD_TIP}>
        <b tabIndex={0} className="font-medium whitespace-nowrap text-fg">
          Direct line to the lead
        </b>
      </Tooltip>
      <span>
        Your message goes straight to it. Whatever dispatched it is not in this conversation and
        sees only what the lead reports up.
      </span>
    </p>
  </div>
);

interface ChatFrameProps {
  readonly height: number;
  readonly maxHeight: number;
  readonly onResize: (height: number) => void;
  /**
   * Told the height of the chat's chrome whenever it changes: everything in the panel but the part
   * that grows (the header, the note and the message box), so the column can size the chat to show
   * a readable stream on top of it.
   */
  readonly onChrome: (height: number) => void;
  /** Bumped by Talk to lead: the cursor goes to the chat's message box. */
  readonly focusCall: number;
  readonly className?: string;
  readonly head: ReactNode;
  readonly children: ReactNode;
}

/** The docked panel itself: its grip, its header and what fills it. */
const ChatFrame = ({
  height,
  maxHeight,
  onResize,
  onChrome,
  focusCall,
  className,
  head,
  children,
}: ChatFrameProps): ReactElement => {
  const frame = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focusCall > 0) {
      frame.current?.querySelector('textarea')?.focus();
    }
  }, [focusCall]);
  useLayoutEffect(() => {
    const box = frame.current;
    if (box === null) {
      return undefined;
    }
    const parts = (): Array<HTMLElement> =>
      [...box.children].filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          getComputedStyle(child).position !== 'absolute' &&
          Number(getComputedStyle(child).flexGrow) === 0,
      );
    const measure = (): void => onChrome(parts().reduce((sum, part) => sum + part.offsetHeight, 0));
    measure();
    if (typeof ResizeObserver !== 'function') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    for (const part of parts()) {
      observer.observe(part);
    }
    return (): void => observer.disconnect();
  }, [onChrome]);
  return (
    <section
      ref={frame}
      aria-label="Lead chat"
      className={cx(
        'relative flex min-h-0 flex-col border-t border-line-solid bg-region',
        className,
      )}
    >
      <ChatGrip height={height} maxHeight={maxHeight} onResize={onResize} />
      <div className="grid flex-none gap-1.5 border-b border-line px-3.5 pt-[9px] pb-2">{head}</div>
      {children}
    </section>
  );
};

type FrameProps = Omit<ChatFrameProps, 'head' | 'children'>;

interface LeadChatProps extends FrameProps, CentreSelection {
  /** The lead's tree, for the cards of the sessions this one dispatched. */
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly actions: SessionActions;
  readonly agentName: (session: SessionView) => string;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
}

/**
 * The chat docked under the org flow: the selected session (the project lead until another is
 * picked on the chart or in Activity), its stream, and the box that messages it with Pause and
 * Stop. The lead's box carries the note that this is a direct line to it. A finished session
 * that is not the lead takes no messages here, as in the Sessions page's agent pane.
 */
export const LeadChat = ({
  node,
  session,
  tree,
  chain,
  model,
  store,
  actions,
  agentName,
  onSelect,
  onClose,
  ...frame
}: LeadChatProps): ReactElement => {
  const live = useLiveSession(store, session.id);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const name = node.agentName;
  const draft = drafts[session.id] ?? '';
  const active = session.state !== 'idle' || live.open;
  const takesMessages = node.lead || active || session.pause !== 'none';
  return (
    <ChatFrame
      {...frame}
      head={
        <>
          <HeadRow>
            <span aria-hidden="true" className="flex">
              <SessionGlyph state={node.state} />
            </span>
            <h2 className={title}>{name}</h2>
            <Badge tone={stateTones[node.state]}>{stateInfo[node.state].label}</Badge>
            {model === null ? null : <Badge mono>{model}</Badge>}
            {node.lead ? (
              <Tooltip content={LEAD_TIP}>
                <Badge tabIndex={0}>Project lead</Badge>
              </Tooltip>
            ) : null}
            <span className="flex-1" />
            <OpenInSessions id={session.id}>Open in Sessions →</OpenInSessions>
            <CloseChat onClose={onClose} />
          </HeadRow>
          <SessionCrumb chain={chain} onSelect={onSelect} />
        </>
      }
    >
      <SessionStream
        key={session.id}
        session={session}
        tree={tree}
        store={store}
        agentName={agentName}
        selectedAgentId=""
        onSelectAgent={onSelect}
        onForceSend={(item) => actions.forceSend(session.id, item)}
      />
      <div className="flex-none border-t border-line">
        {actions.problem === null ? null : (
          <div className="mx-auto w-full max-w-[760px] px-4 pt-2">
            <InlineNotice tone="warn" boxed>
              {actions.problem}
            </InlineNotice>
          </div>
        )}
        {takesMessages ? (
          <>
            {node.lead ? <DirectLine /> : null}
            <Composer
              label={`Message ${name}`}
              placeholder={`Message ${name}`}
              value={draft}
              onValueChange={(next) => setDrafts({ ...drafts, [session.id]: next })}
              onSend={() => {
                if (actions.send(session.id, draft)) {
                  setDrafts({ ...drafts, [session.id]: '' });
                }
              }}
              {...(actions.busy(session.id) ? { onStop: () => actions.stop(session.id) } : {})}
              stopLabel="Stop"
              actions={
                <PauseControls
                  session={session}
                  active={active}
                  onPause={() => actions.pause(session.id)}
                  onResume={() => actions.resume(session.id)}
                  size="md"
                />
              }
            />
          </>
        ) : (
          <p className="m-0 mx-auto w-full max-w-[760px] px-4 py-3 text-label text-dim">
            {name} has finished, so it takes no messages. Open it in Sessions to read it in full.
          </p>
        )}
      </div>
    </ChatFrame>
  );
};

interface StartChatProps extends FrameProps {
  readonly project: Project;
  readonly actions: SessionActions;
  /** The hub named the session the first message started. */
  readonly onStarted: (sessionId: string) => void;
  readonly onClose: () => void;
}

/**
 * The chat while the project has no lead: pick the agent attached to the project that should lead
 * it and write its first message. That message starts the session, which becomes the lead and
 * draws its tree on the chart.
 */
export const StartChat = ({
  project,
  actions,
  onStarted,
  onClose,
  ...frame
}: StartChatProps): ReactElement => (
  <ChatFrame
    {...frame}
    head={
      <HeadRow>
        <Tooltip content={LEAD_TIP}>
          <h2 tabIndex={0} className={title}>
            Project lead
          </h2>
        </Tooltip>
        <Tooltip content="Your first message starts a session here, and that session becomes the lead.">
          <Badge tabIndex={0}>No session yet</Badge>
        </Tooltip>
        <Badge mono>{project.name}</Badge>
        <span className="flex-1" />
        <CloseChat onClose={onClose} />
      </HeadRow>
    }
  >
    <StartPanel
      projectId={project.id}
      lastOpened={project.id}
      starting={actions.starting}
      onStart={(input) => actions.startSession(input, onStarted)}
    />
  </ChatFrame>
);
