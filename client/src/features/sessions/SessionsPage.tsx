import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';

import { dispatcherOf, projectLeads } from '../org/running/sessionTrees';
import { useAgents, useProjects } from '../library/api/queries';
import { sortedBy } from '../library/logic/libraryLists';
import { useAllSessions, useSessions } from './api/queries';
import type { SessionView } from './api/types';
import { AgentPane } from './components/AgentPane';
import { Conversation } from './components/Conversation';
import { SessionList } from './components/SessionList';
import { StartPanel } from './components/StartPanel';
import { createLiveStore, useLiveSession } from './logic/liveStore';
import type { SessionRow } from './logic/sessionList';
import { liveSessionIds, rowOf, sessionColumns } from './logic/sessionList';
import type { ProjectChoice } from './logic/startSession';
import { NO_PROJECT } from './logic/startSession';
import { HandOffProvider } from './handOffState';
import { useFollowHandOff } from './useFollowHandOff';
import { useOpenSession } from './useOpenSession';
import { useSessionActions } from './useSessionActions';

/** Agent and project names for a session row; a loading or deleted one reads as a plain word. */
const useNames = (): {
  agentName: (session: SessionView) => string;
  projectName: (session: SessionView) => string;
  /** The agent a handed-over session is with: the receiver's agent, else "an agent"; null if not handed over. */
  handedToName: (session: SessionView) => string | null;
  /** The agent that dispatched a session, when that session is among `known` and is not handed over; else null. */
  dispatchedByName: (session: SessionView) => string | null;
  /** Every session the user has, which the receiver of a hand-over is found in. */
  known: ReadonlyArray<SessionView>;
} => {
  const agents = useAgents();
  const projects = useProjects();
  const every = useAllSessions();
  const known = every.data ?? [];
  const knownById = new Map(known.map((candidate) => [candidate.id, candidate]));
  const agentNameOf = (session: SessionView): string => {
    if (session.agentId === null) {
      return 'deleted agent';
    }
    return agents.data?.find((agent) => agent.id === session.agentId)?.name ?? 'agent';
  };
  return {
    known,
    handedToName: (session) => {
      if (session.handedTo === null) {
        return null;
      }
      const receiver = known.find((candidate) => candidate.id === session.handedTo);
      return receiver === undefined ? 'an agent' : agentNameOf(receiver);
    },
    // a handed-over session's dispatcher is its receiver, which `handedTo` already names
    dispatchedByName: (session) => {
      const dispatcher = session.handedTo === null ? dispatcherOf(session, knownById) : undefined;
      return dispatcher === undefined ? null : agentNameOf(dispatcher);
    },
    agentName: agentNameOf,
    projectName: (session) => {
      if (session.noProject) {
        return 'no project';
      }
      if (session.projectId === null) {
        return 'deleted project';
      }
      return projects.data?.find((project) => project.id === session.projectId)?.name ?? 'project';
    },
  };
};

/**
 * The sessions the list is built from: the ones the owner started, or, on a project's tab, every
 * session, since the project's leads are mostly dispatched ones that the top-level list leaves out.
 */
const useListedSessions = (projectId: number | undefined): ReturnType<typeof useSessions> => {
  const topLevel = useSessions();
  const every = useAllSessions();
  return projectId === undefined ? topLevel : every;
};

/** What an open session works in, as the start panel's project choice: No project, its project, or neither. */
const workedIn = (session: SessionView | undefined): ProjectChoice => {
  if (session?.noProject === true) {
    return NO_PROJECT;
  }
  return session?.projectId ?? undefined;
};

/**
 * What a project's Sessions tab lists, out of every session: its leads (`projectLeads`), plus the
 * sessions the owner handed over in it. A hand-over makes the receiver the session's dispatcher
 * (server/modules/sessions/handover.ts), so one handed to a session of the same project is no lead
 * by the lead rule, yet it is the owner's own and stays listed.
 * O(n log n) time, O(n) memory: `projectLeads` sorts a copy, then one pass over `every`.
 */
export const projectRows = (
  every: ReadonlyArray<SessionView>,
  projectId: number,
): Array<SessionView> => {
  const leads = projectLeads(every, projectId);
  const listed = new Set(leads.map((lead) => lead.id));
  return [
    ...leads,
    ...every.filter(
      (session) =>
        session.projectId === projectId && session.handedTo !== null && !listed.has(session.id),
    ),
  ];
};

/**
 * The list's rows (the `listed` sessions, or a project's leads and hand-overs out of every session)
 * and the one opened by default, the newest not set aside.
 */
const rowsOf = (
  listed: ReadonlyArray<SessionView>,
  names: ReturnType<typeof useNames>,
  projectId: number | undefined,
  every: ReadonlyArray<SessionView>,
): { rows: Array<SessionRow>; newest: SessionRow | undefined } => {
  // liveness reads every session, not only the listed rows: on the main list (top-level sessions
  // only) an agent a session dispatched, a hand-off successor included, is not a row itself
  const live = liveSessionIds([...every, ...listed]);
  const rows = (projectId === undefined ? listed : projectRows(listed, projectId)).map((session) =>
    rowOf(session, {
      live: live.has(session.id),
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
    <Spinner className="m-auto" label="Loading the session" />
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
  const names = useNames();
  const [store] = useState(createLiveStore);
  const [pickedAgent, setPickedAgent] = useState<{ root: string; id: string } | null>(null);
  // a draft is the start panel and its list row; it holds the project of the session left behind
  // each draft has its own id, which a start carries so its answer finds the draft that asked
  const [draft, setDraft] = useState<{ id: number; lastOpened: ProjectChoice } | null>(null);
  const draftCount = useRef(0);
  const middleRegion = useRef<HTMLElement>(null);
  // Talk to lead: the start panel first when there is no lead to talk to, then the focus
  const talkStarted = useRef(false);

  const { rows, newest } = rowsOf(sessions.data ?? [], names, projectId, names.known);
  const shownId = params.get('id') ?? newest?.session.id ?? null;
  // while a draft is open no session is
  const selectedId = draft === null ? shownId : null;

  const { session, entries, failure, follow } = useOpenSession(selectedId);
  const actions = useSessionActions({ store, follow, entries, draftId: draft?.id ?? null });
  const live = useLiveSession(store, selectedId);

  // the agent picked in the tree belongs to the session it was picked in
  const pickedHere =
    pickedAgent?.root === selectedId && entries?.some((entry) => entry.id === pickedAgent.id);
  const selectedAgentId = pickedHere === true ? pickedAgent.id : (selectedId ?? '');
  const pick = (id: string): void => {
    if (session !== undefined) {
      setPickedAgent({ root: session.id, id });
    }
  };

  const handOff = useFollowHandOff(session, selectedId);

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

  /** The middle: the start panel while drafting, else the open session's conversation. */
  const middle = (): ReactElement => {
    if (draft !== null) {
      return (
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
        />
      );
    }
    if (session === undefined) {
      return <NoSession selectedId={selectedId} failure={failure} />;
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
        known={names.known}
        selectedAgentId={selectedAgentId}
        onSelectAgent={pick}
        handedOffFrom={handOff.handedOffFrom}
        onDismissHandedOff={handOff.dismiss}
      />
    );
  };

  return (
    <HandOffProvider>
      <Regions columns={columnsOf(projectId)} className="max-lg:h-auto max-lg:grid-cols-1">
        <Panel tone="rail" aria-label="Sessions" className="max-lg:max-h-[50vh]">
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
        </Panel>
        <Panel
          ref={middleRegion}
          aria-label={draft === null ? 'Conversation' : 'New session'}
          className="max-lg:h-[760px]"
        >
          {middle()}
        </Panel>
        <Panel tone="rail" aria-label="Agents" className="max-lg:h-[760px]">
          {session === undefined || entries === undefined ? null : (
            <AgentPane
              root={session}
              tree={entries}
              store={store}
              agentName={names.agentName}
              selectedId={selectedAgentId}
              onSelect={pick}
              onSend={(id, text) => actions.send(id, text, undefined)}
              onForceSend={actions.forceSend}
            />
          )}
        </Panel>
      </Regions>
    </HandOffProvider>
  );
};
