import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, Regions } from '@/components/ui/Panel';
import { PageLoading } from '@/components/ui/PageLoading';

import { projectLeads } from '../org/running/sessionTrees';
import { useAgents, useProjects } from '../library/api/queries';
import { sortedBy } from '../library/logic/libraryLists';
import { useProjectLeads } from './api/boundedReads';
import { useSessions } from './api/queries';
import type { SessionView } from './api/types';
import { AgentPane } from './components/AgentPane';
import { Conversation } from './components/Conversation';
import { SessionList } from './components/SessionList';
import { StartPanel } from './components/StartPanel';
import { createLiveStore, useLiveSession } from './logic/liveStore';
import type { SessionRow } from './logic/sessionList';
import { isPaneSession } from './logic/observers';
import { isOwnerStarted } from './logic/ownerStarted';
import { rowOf, sessionColumns } from './logic/sessionList';
import type { ProjectChoice } from './logic/startSession';
import { NO_PROJECT } from './logic/startSession';
import { HandOffProvider } from './handOffState';
import { PhoneBackBar } from './phone/PhoneBackBar';
import { phoneRegionLabel, usePhoneNavigation } from './phone/usePhoneNavigation';
import { useFollowHandOff } from './useFollowHandOff';
import { useOpenSession } from './useOpenSession';
import { sendFromBox } from './walkthroughs/sendFromBox';
import { useNames } from './useNames';
import { useSessionActions } from './useSessionActions';
import { useStickyDefault } from './useStickyDefault';

/**
 * The sessions the list is built from: the ones the owner started, or, on a project's tab, the
 * project's leads, since they are mostly dispatched ones that the top-level list leaves out.
 */
const useListedSessions = (projectId: number | undefined): ReturnType<typeof useSessions> => {
  const topLevel = useSessions();
  const leads = useProjectLeads(projectId);
  return projectId === undefined ? topLevel : leads;
};

const openedId = (drafting: boolean, phoneList: boolean, shownId: string | null): string | null =>
  drafting || phoneList ? null : shownId;

/** What an open session works in, as the start panel's project choice: No project, its project, or neither. */
const workedIn = (session: SessionView | undefined): ProjectChoice => {
  if (session?.noProject === true) {
    return NO_PROJECT;
  }
  return session?.projectId ?? undefined;
};

/**
 * The list's rows and the one opened by default, the newest row not set aside. The top-bar list
 * shows the sessions the owner started, whatever the rows it was given hold; a project's tab shows
 * the highest session of the project out of every session (`projectLeads`). An observer session is
 * never a row: the Agents column lists it with the chat it watches.
 */
const rowsOf = (
  listed: ReadonlyArray<SessionView>,
  names: ReturnType<typeof useNames>,
  projectId: number | undefined,
): { rows: Array<SessionRow>; newest: SessionRow | undefined } => {
  const chats = (
    projectId === undefined ? listed.filter(isOwnerStarted) : projectLeads(listed, projectId)
  ).filter((session) => session.mode !== 'observe');
  const rows = chats.map((session) =>
    rowOf(session, {
      agent: names.agentName(session),
      project: names.projectName(session),
      handedTo: names.handedToName(session),
      dispatchedBy: names.dispatchedByName(session),
    }),
  );
  const [newest] = sortedBy(
    rows.filter((row) => !row.session.retired),
    sessionColumns,
    { key: 'recent', direction: 'desc' },
  );
  return { rows, newest };
};

/**
 * Whether the middle has finished loading what it was asked to show: the start panel once the
 * agents and projects are in, the open session once it loaded or failed, and, with none picked, once
 * the list has answered. A Talk to lead request is carried out, or dropped, at that point.
 */
const middleSettled = (state: {
  readonly drafting: boolean;
  readonly startReady: boolean;
  readonly selectedId: string | null;
  readonly listPending: boolean;
  readonly opened: boolean;
}): boolean => {
  if (state.drafting) {
    return state.startReady;
  }
  return state.selectedId === null ? !state.listPending : state.opened;
};

/** The page's columns: beside a project's own rail the agent column gives way before the conversation does. */
const columnsOf = (projectId: number | undefined): string =>
  `260px minmax(0,1fr) ${projectId === undefined ? '540px' : 'clamp(380px,38%,540px)'}`;

/** What the middle shows while no session is open: nothing picked, the open one failed, or loading. */
const NoSession = ({
  selectedId,
  failure,
}: {
  readonly selectedId: string | null;
  readonly failure: string | null;
}): ReactElement => {
  if (selectedId === null) {
    return (
      <EmptyState
        className="h-full"
        title="Pick a session"
        description="Choose a session on the left to read its conversation and watch its agents."
      />
    );
  }
  return failure === null ? (
    <PageLoading label="Loading the session" />
  ) : (
    <EmptyState className="h-full" title="That session could not be opened" description={failure} />
  );
};

interface SessionsPageProps {
  /**
   * Scopes the page to one project (its Sessions tab): the list holds that project's sessions only,
   * and New session starts one in it with one of the agents attached to it.
   */
  readonly projectId?: number;
  /**
   * The owner pressed Talk to lead and is waiting for the message box: it takes focus as soon as
   * it is on screen, after the start panel is opened first when `start` is set. `onTalked` is
   * called once, when the box has the focus, so the request is not carried out again.
   */
  readonly talk?: { readonly start: boolean };
  readonly onTalked?: () => void;
}

/**
 * The Sessions page: your sessions on the left, the open one's conversation in the middle, and
 * the dispatch tree with the selected agent's stream on the right. The server is the source of
 * truth: the page reads everything over GET on load and after a socket reconnect, a pushed
 * session row swaps into the list and tree, and the socket's events fill in what is being written.
 * New session drafts a row at the top of the list and puts the start panel where the conversation
 * is; the hub's answer to the first message turns the draft into the session it created. On a
 * project's page (`projectId`) the same page lists only that project's sessions.
 */
export const SessionsPage = ({ projectId, talk, onTalked }: SessionsPageProps): ReactElement => {
  const [params, setParams] = useSearchParams();
  const sessions = useListedSessions(projectId);
  const agents = useAgents();
  const projectList = useProjects();
  const names = useNames(sessions.data);
  const [store] = useState(createLiveStore);
  const [pickedAgent, setPickedAgent] = useState<{ root: string; id: string } | null>(null);
  // a draft is the start panel and its list row; it holds the project of the session left behind
  // each draft has its own id, which a start carries so its answer finds the draft that asked
  const [draft, setDraft] = useState<{ id: number; lastOpened: ProjectChoice } | null>(null);
  const draftCount = useRef(0);
  const middleRegion = useRef<HTMLElement>(null);
  // Talk to lead: the start panel first when there is no lead to talk to, then the focus
  const talkStarted = useRef(false);

  const { phone, phoneList, leaveSession } = usePhoneNavigation(draft !== null, talk !== undefined);

  const { rows, newest } = rowsOf(sessions.data ?? [], names, projectId);
  const defaultId = useStickyDefault(newest?.session.id ?? null);
  const shownId = params.get('id') ?? defaultId;
  const selectedId = openedId(draft !== null, phoneList, shownId);

  const { session, entries, failure, follow } = useOpenSession(selectedId);
  const actions = useSessionActions({ store, follow, entries, draftId: draft?.id ?? null });
  const live = useLiveSession(store, selectedId);

  // the agent picked in the tree belongs to the session it was picked in
  const pickedHere =
    pickedAgent?.root === selectedId &&
    entries !== undefined &&
    isPaneSession(entries, pickedAgent.id);
  const selectedAgentId = pickedHere ? pickedAgent.id : (selectedId ?? '');
  const pick = (id: string): void => {
    if (session !== undefined) {
      setPickedAgent({ root: session.id, id });
    }
  };

  const handOff = useFollowHandOff(session, selectedId);

  const backToList = (): void => {
    setDraft(null);
    leaveSession();
  };

  // pressing New session with a draft already open keeps that draft
  const startDraft = (): void => {
    if (draft === null) {
      draftCount.current += 1;
      setDraft({ id: draftCount.current, lastOpened: workedIn(session) });
    }
  };

  // every render until what the middle shows has settled: the conversation or the start panel may
  // still be loading, and the request ends there whether or not a message box came of it
  useEffect(() => {
    if (talk === undefined) {
      talkStarted.current = false;
      return;
    }
    if (talk.start && !talkStarted.current) {
      talkStarted.current = true;
      if (draft === null) {
        draftCount.current += 1;
        setDraft({ id: draftCount.current, lastOpened: workedIn(session) });
      }
      return;
    }
    const settled = middleSettled({
      drafting: draft !== null,
      startReady: !agents.isPending && !projectList.isPending,
      selectedId,
      listPending: sessions.isPending,
      opened: session !== undefined || failure !== null,
    });
    if (settled) {
      middleRegion.current?.querySelector('textarea')?.focus();
      onTalked?.();
    }
  });

  const agentPane = (phoneSheet: boolean): ReactElement | null =>
    session === undefined || entries === undefined ? null : (
      <AgentPane
        root={session}
        tree={entries}
        store={store}
        agentName={names.agentName}
        selectedId={selectedAgentId}
        onSelect={pick}
        onSend={(id, text) => sendFromBox(actions, id, text, undefined)}
        onForceSend={actions.forceSend}
        phone={phoneSheet}
      />
    );

  const withBack = (title: string, body: ReactElement): ReactElement =>
    phone ? (
      <>
        <PhoneBackBar title={title} onBack={backToList} />
        {body}
      </>
    ) : (
      body
    );

  /** The middle: the start panel while drafting, else the open session's conversation. */
  const middle = (): ReactElement => {
    if (draft !== null) {
      return withBack(
        'New session',
        <StartPanel
          starting={actions.starting}
          lastOpened={draft.lastOpened}
          {...(projectId === undefined ? {} : { projectId })}
          onStart={(input) =>
            actions.startSession(input, (id) => {
              setDraft(null);
              setParams({ id });
            })
          }
        />,
      );
    }
    if (session === undefined) {
      return withBack('Session', <NoSession selectedId={selectedId} failure={failure} />);
    }
    return (
      <Conversation
        session={session}
        tree={entries ?? []}
        store={store}
        actions={actions}
        agent={agents.data?.find((candidate) => candidate.id === session.agentId)}
        agentName={names.agentName}
        projectName={names.projectName(session)}
        handedToName={names.handedToName(session) ?? 'an agent'}
        selectedAgentId={selectedAgentId}
        onSelectAgent={pick}
        handedOffFrom={handOff.handedOffFrom}
        onDismissHandedOff={handOff.dismiss}
        {...(phone
          ? {
              phone: {
                onBack: backToList,
                agentsPane: agentPane(true),
                onOpenAgents: () => pick(session.id),
              },
            }
          : {})}
      />
    );
  };

  const sessionList = (
    <SessionList
      rows={rows}
      status={sessions.status}
      errorMessage={sessions.error?.message ?? ''}
      onRetry={sessions.refetch}
      selectedId={selectedId}
      onSelect={(id) => {
        setDraft(null);
        setParams({ id });
      }}
      drafting={draft !== null}
      onNew={startDraft}
      liveContext={
        selectedId !== null && live.context !== null
          ? { id: selectedId, context: live.context }
          : null
      }
    />
  );

  if (phone) {
    return (
      <HandOffProvider>
        <Panel
          ref={middleRegion}
          tone={phoneList ? 'rail' : 'work'}
          aria-label={phoneRegionLabel(phoneList, draft !== null)}
          className="h-full"
        >
          {phoneList ? sessionList : middle()}
        </Panel>
      </HandOffProvider>
    );
  }

  return (
    <HandOffProvider>
      <Regions columns={columnsOf(projectId)}>
        <Panel tone="rail" aria-label="Sessions">
          {sessionList}
        </Panel>
        <Panel ref={middleRegion} aria-label={draft === null ? 'Conversation' : 'New session'}>
          {middle()}
        </Panel>
        <Panel tone="rail" aria-label="Agents">
          {agentPane(false)}
        </Panel>
      </Regions>
    </HandOffProvider>
  );
};
