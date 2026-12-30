import { useQueryClient } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useCallback, useId, useMemo, useRef, useState } from 'react';

import { inBackground } from '@/lib/background';
import { SMALL_QUERY, useMediaQuery } from '@/lib/useMediaQuery';

import { artifactKeys } from './api/cache';
import type { ArtifactDetail } from './api/types';
import { useArtifactNames } from './components/Atoms';
import type { SideTab } from './components/ChatSide';
import { ChatSide } from './components/ChatSide';
import type { Reveal } from './components/FramePane';
import type { EarlierMarks } from './components/MarkToolbar';
import { MarkToolbar } from './components/MarkToolbar';
import { PhoneChat } from './components/PhoneChat';
import { VersionRow } from './components/VersionRow';
import type { ViewMode } from './components/VersionRow';
import type { VersionMarks } from './components/VersionMarks';
import { MarksList } from './components/VersionMarks';
import { ViewerHeader } from './components/ViewerHeader';
import { SideStage, TabsStage } from './components/ViewerStage';
import type { MarkTool } from './logic/marks';
import { markStandingOf, unsentOf } from './logic/marks';
import { knownName, nameOf } from './logic/nameLookup';
import { splitLabels } from './logic/versions';
import { useLiveCue } from './useLiveCue';
import { useMarkEditing } from './useMarkEditing';
import { useProofFacts } from './useProofFacts';
import { useSessionChat } from './useSessionChat';
import { OutOfDateEdge } from './share/OutOfDateEdge';
import { useShareEntry } from './share/useShareEntry';
import { useToolKeys } from './useToolKeys';

interface ArtifactViewerProps {
  readonly artifact: ArtifactDetail;
}

interface SelectedMark {
  readonly frameId: string;
  readonly markId: number;
}

/**
 * The artifact (docs/mockups/artifact-tabs.html): its frames, shown as versions in a fixed-height
 * area where each page scrolls inside, as tabs (the default) or side by side; the markup bar; and
 * the one chat panel, which collapses while Side by side is on so the columns get its width. A mark
 * belongs to its frame and the version it was drawn on, and one send attaches every version's
 * unsent marks (the chat's `artifactId`). An artifact with one frame has no version row.
 */
export const ArtifactViewer = ({ artifact }: ArtifactViewerProps): ReactElement => {
  const { frames, marks } = artifact;
  const names = useArtifactNames();
  const client = useQueryClient();
  const wide = useMediaQuery('(min-width: 1024px)');
  const narrow = useMediaQuery(SMALL_QUERY);
  const panelId = useId();
  const [tool, setTool] = useState<MarkTool>('interact');
  const [earlier, setEarlier] = useState<EarlierMarks>('dim');
  const [wantedView, setWantedView] = useState<ViewMode>('tabs');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [selectedMark, setSelectedMark] = useState<SelectedMark | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [tab, setTab] = useState<SideTab>('chat');
  const [sheet, setSheet] = useState(false);
  const [text, setText] = useState('');
  const [drafting, setDrafting] = useState<string | null>(null);
  const discards = useRef(new Map<string, () => void>());
  const live = useLiveCue(artifact.version);

  // The version in front: the one picked, else the first. A version an agent removed falls back to the first.
  const activeFrame = frames.find((frame) => frame.id === pickedId) ?? frames[0];
  const view: ViewMode = narrow || frames.length < 2 ? 'tabs' : wantedView;
  const sideBySide = view === 'side';
  const showMark = (frameId: string, markId: number): void => {
    setSelectedMark({ frameId, markId });
    setPickedId(frameId);
    setReveal((held) => ({ markId, nonce: (held?.nonce ?? 0) + 1 }));
    setSheet(false);
  };
  const shareEntry = useShareEntry({
    artifact,
    wide,
    view,
    onTab: setTab,
    onView: setWantedView,
    onShowMark: showMark,
  });

  const chat = useSessionChat(artifact.createdBySessionId, artifact.chat.sessionId, () =>
    inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(artifact.id) })),
  );

  const proofFacts = useProofFacts(artifact, names);

  const onDrafting = useCallback((frameId: string, discard: (() => void) | null): void => {
    if (discard === null) {
      discards.current.delete(frameId);
      setDrafting((held) => (held === frameId ? null : held));
    } else {
      discards.current.set(frameId, discard);
      setDrafting(frameId);
    }
  }, []);
  const discardDraft = useCallback((): void => {
    for (const discard of discards.current.values()) {
      discard();
    }
  }, []);
  const editing = useMarkEditing(artifact.id, setTool);
  const discardAll = useCallback((): void => {
    discardDraft();
    editing.cancelRedraw();
  }, [discardDraft, editing.cancelRedraw]);
  useToolKeys(setTool, discardAll);

  const labels = useMemo(() => splitLabels(frames.map((frame) => frame.label)), [frames]);
  const nameById = useMemo(
    () =>
      Object.fromEntries(
        frames.map((frame, index) => [frame.id, labels.names[index] ?? frame.label]),
      ),
    [frames, labels],
  );
  const groups: Array<VersionMarks> = frames.map((frame) => ({
    frame,
    marks: marks.filter((mark) => mark.frameId === frame.id),
  }));
  const unsentByFrame = Object.fromEntries(
    groups.map((group) => [group.frame.id, unsentOf(group.marks).length]),
  );
  const standing = markStandingOf(marks, artifact.version);

  const markDrawn = (frameId: string, markId: number): void => {
    setSelectedMark({ frameId, markId });
    setTab('marks');
  };

  const agentName =
    chat.open.session === undefined ? null : nameOf(names.agentName(chat.open.session.agentId));

  const side = (
    <ChatSide
      source={{ artifactId: artifact.id }}
      totalMarks={standing.live.length}
      outsideMarks={standing.outside}
      unsentMarks={standing.unsent}
      marks={marks}
      onSelectMark={(frameId, markId) => {
        showMark(frameId, markId);
        setTab('marks');
      }}
      marksPanel={
        <MarksList
          groups={groups}
          version={artifact.version}
          selected={selectedMark}
          editing={editing}
          onSelectMark={showMark}
          onOpenVersion={setPickedId}
        />
      }
      tab={tab}
      onTab={setTab}
      sessions={chat.sessions}
      madeBySessionId={chat.madeBy}
      sessionId={chat.sessionId}
      onPickSession={chat.pick}
      open={chat.open}
      store={chat.store}
      actions={chat.actions}
      agentName={(session) => names.agentName(session.agentId)}
      projectName={(session) =>
        session.noProject
          ? knownName('no project')
          : (names.projectName(session.projectId) ?? knownName('no project'))
      }
      draft={text}
      onDraftChange={setText}
      share={shareEntry.side}
    />
  );

  const shared = {
    artifact,
    tool,
    earlier,
    selectedMark,
    reveal,
    locked: drafting !== null,
    narrow,
    onDrafting,
    onLockedPointer: discardDraft,
    onMarkSaved: markDrawn,
    onMarkSelect: (frameId: string, markId: number): void => {
      setSelectedMark({ frameId, markId });
      setTab('marks');
    },
    redraw: editing.redrawOnPage,
    onRedrawn: editing.redrawn,
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-region">
      <ViewerHeader
        artifact={artifact}
        project={names.projectName(artifact.projectId)}
        agent={names.agentName(artifact.createdByAgentId)}
        live={live}
        shared={shareEntry.share?.status === 'active' ? shareEntry.share.access : null}
        onShare={shareEntry.inPanel ? null : shareEntry.open}
      />
      {shareEntry.band}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col bg-region">
          <MarkToolbar
            tool={tool}
            onTool={setTool}
            earlier={earlier}
            onEarlier={setEarlier}
            earlierCount={standing.earlier}
            total={standing.live.length}
            outside={standing.outside}
            guests={standing.guests}
            unsent={standing.unsent}
            redrawing={editing.redrawHint}
            disabled={activeFrame === undefined}
            offReason={
              activeFrame?.kind === 'video'
                ? 'Marks go on screenshots and pages. Pause on a step and open its screenshot to mark it.'
                : null
            }
          />
          {activeFrame === undefined ? null : (
            <>
              <VersionRow
                frames={frames}
                activeId={activeFrame.id}
                view={view}
                unsentByFrame={unsentByFrame}
                onPick={setPickedId}
                onView={setWantedView}
                sideOffered={!narrow}
                panelId={panelId}
              />
              <OutOfDateEdge
                artifactId={artifact.id}
                behind={shareEntry.behind}
                marks={artifact.marks}
                onShowMark={showMark}
              >
                {sideBySide ? (
                  <SideStage
                    shared={shared}
                    frames={frames}
                    names={nameById}
                    activeId={activeFrame.id}
                    unsentByFrame={unsentByFrame}
                    onActivate={setPickedId}
                  />
                ) : (
                  <TabsStage
                    shared={shared}
                    frame={activeFrame}
                    proofFacts={proofFacts}
                    panel={
                      frames.length < 2
                        ? null
                        : { id: panelId, labelledBy: `${panelId}-tab-${activeFrame.id}` }
                    }
                  />
                )}
              </OutOfDateEdge>
            </>
          )}
        </div>
        {wide && !sideBySide ? (
          <aside
            aria-label="Chat and marks"
            className="flex min-h-0 w-[400px] flex-none flex-col border-l border-line-solid bg-rail"
          >
            {side}
          </aside>
        ) : null}
      </div>
      {shareEntry.screen}
      {wide ? null : (
        <PhoneChat
          open={sheet}
          onOpenChange={setSheet}
          chatName={agentName ?? 'the agent'}
          unsent={standing.unsent}
        >
          {side}
        </PhoneChat>
      )}
    </div>
  );
};
