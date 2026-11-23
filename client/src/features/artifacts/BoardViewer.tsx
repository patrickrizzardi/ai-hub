import { useQueryClient } from '@tanstack/react-query';
import type { ArtifactFrameLayout } from '@shared/validation/Artifact';
import type { ReactElement } from 'react';
import { useCallback, useMemo, useState } from 'react';

import { InlineNotice } from '@/components/ui/InlineNotice';
import { inBackground } from '@/lib/background';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { artifactKeys } from './api/cache';
import { useMoveFrame } from './api/queries';
import type { ArtifactDetail, ArtifactFrame } from './api/types';
import { useArtifactNames } from './components/Atoms';
import { BoardCanvas } from './components/board/BoardCanvas';
import { BoardHeader } from './components/board/BoardHeader';
import type { FrameMarks } from './components/board/BoardMarks';
import { BoardMarksList, BoardUnsentStrip } from './components/board/BoardMarks';
import type { SideTab } from './components/ChatSide';
import { ChatSide } from './components/ChatSide';
import type { EarlierMarks } from './components/MarkToolbar';
import { MarkToolbar } from './components/MarkToolbar';
import { PhoneChat } from './components/PhoneChat';
import { badgeOf } from './logic/marks';
import type { MarkTool } from './logic/marks';
import { PROBE_HEIGHT } from './logic/pageHeight';
import { useBoardView } from './useBoardView';
import { useLiveCue } from './useLiveCue';
import { useSessionChat } from './useSessionChat';
import { useToolKeys } from './useToolKeys';

const doNothing = (): void => undefined;

interface BoardViewerProps {
  readonly artifact: ArtifactDetail;
}

/**
 * The artifact's canvas (docs/mockups/artifact-boards.html, screen 2): its frames side by side,
 * each as tall as its page, the markup bar and the one chat panel. A mark belongs to its frame and
 * the version it was drawn on, and one send attaches every frame's unsent marks (the chat's
 * `artifactId`). An artifact with one frame is a canvas with one frame.
 */
export const BoardViewer = ({ artifact }: BoardViewerProps): ReactElement => {
  const { frames, marks } = artifact;
  const names = useArtifactNames();
  const client = useQueryClient();
  const wide = useMediaQuery('(min-width: 1024px)');
  const narrow = useMediaQuery('(max-width: 639px)');
  const [tool, setTool] = useState<MarkTool>('interact');
  const [earlier, setEarlier] = useState<EarlierMarks>('dim');
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [selectedMark, setSelectedMark] = useState<{
    frameId: string;
    markId: number;
  } | null>(null);
  const [tab, setTab] = useState<SideTab>('chat');
  const [sheet, setSheet] = useState(false);
  const [text, setText] = useState('');
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({});
  const moveFrame = useMoveFrame(artifact.id);

  const onHeight = useCallback((frameId: string, height: number): void => {
    setHeights((held) => (held[frameId] === height ? held : { ...held, [frameId]: height }));
  }, []);
  const placements = useMemo(
    () =>
      frames.map((frame) => ({
        id: frame.id,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: heights[frame.id] ?? PROBE_HEIGHT,
      })),
    [frames, heights],
  );
  const measured = frames.every((frame) => heights[frame.id] !== undefined);
  const boardView = useBoardView(placements, measured, narrow);
  const live = useLiveCue(artifact.version);

  const chat = useSessionChat(artifact.createdBySessionId, () =>
    inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(artifact.id) })),
  );
  useToolKeys(setTool, doNothing);

  const groups: Array<FrameMarks> = frames.map((frame) => ({
    frame,
    marks: marks.filter((mark) => mark.frameId === frame.id),
  }));
  const unsent = marks.filter((mark) => mark.sentAt === null).length;
  const earlierCount = marks.filter((mark) => mark.version < artifact.version).length;

  const place = useCallback(
    (frame: ArtifactFrame, layout: ArtifactFrameLayout, settled: () => void): void => {
      const patch = {
        ...(layout.x === frame.x ? {} : { x: layout.x }),
        ...(layout.y === frame.y ? {} : { y: layout.y }),
        ...(layout.width === frame.width ? {} : { width: layout.width }),
      };
      if (Object.keys(patch).length === 0) {
        settled();
        return;
      }
      moveFrame.mutate({ frameId: frame.id, layout: patch }, { onSettled: settled });
    },
    // `mutate` is stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [moveFrame.mutate],
  );

  // Nothing scrolls inside a frame: showing a mark moves the canvas to it
  const selectMark = (frameId: string, markId: number): void => {
    setSelectedMark({ frameId, markId });
    setSelectedFrameId(frameId);
    const mark = marks.find((candidate) => candidate.id === markId);
    const placement = placements.find((candidate) => candidate.id === frameId);
    if (mark !== undefined && placement !== undefined) {
      const at = badgeOf(mark.shape);
      boardView.revealPoint({ x: placement.x + at.x, y: placement.y + at.y });
    }
    setSheet(false);
  };
  const markDrawn = (frameId: string, markId: number): void => {
    setSelectedMark({ frameId, markId });
    setTab('marks');
  };

  const agentName =
    chat.open.session === undefined ? null : names.agentName(chat.open.session.agentId);

  const side = (
    <ChatSide
      source={{ artifactId: artifact.id }}
      totalMarks={marks.length}
      unsentMarks={unsent}
      marksPanel={
        <BoardMarksList
          groups={groups}
          version={artifact.version}
          selected={selectedMark}
          onSelectMark={selectMark}
          onZoomToFrame={(frameId) => {
            setSelectedFrameId(frameId);
            boardView.zoomToFrame(frameId);
          }}
        />
      }
      strip={
        <BoardUnsentStrip
          groups={groups}
          version={artifact.version}
          onSelectMark={(frameId, markId) => {
            selectMark(frameId, markId);
            setTab('marks');
          }}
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
        session.noProject ? 'no project' : (names.projectName(session.projectId) ?? 'no project')
      }
      draft={text}
      onDraftChange={setText}
    />
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-region">
      <BoardHeader
        title={artifact.title}
        frameCount={frames.length}
        version={artifact.version}
        project={names.projectName(artifact.projectId)}
        agent={names.agentName(artifact.createdByAgentId)}
        updatedAt={artifact.updatedAt}
        live={live}
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col bg-region">
          <MarkToolbar
            tool={tool}
            onTool={setTool}
            earlier={earlier}
            onEarlier={setEarlier}
            earlierCount={earlierCount}
            total={marks.length}
            unsent={unsent}
            disabled={frames.length === 0}
          />
          {moveFrame.isError ? (
            <div className="px-3 pt-2">
              <InlineNotice tone="warn" boxed>
                The frame could not be moved: {moveFrame.error.message}
              </InlineNotice>
            </div>
          ) : null}
          <BoardCanvas
            artifact={artifact}
            heights={heights}
            boardView={boardView}
            tool={tool}
            earlier={earlier}
            selectedFrameId={selectedFrameId}
            selectedMark={selectedMark}
            narrow={narrow}
            onSelectFrame={setSelectedFrameId}
            onHeight={onHeight}
            onMarkSaved={markDrawn}
            onMarkSelect={(frameId, markId) => {
              setSelectedMark({ frameId, markId });
              setTab('marks');
            }}
            onPlace={place}
          />
        </div>
        {wide ? (
          <aside
            aria-label="Chat and marks"
            className="flex min-h-0 w-[400px] flex-none flex-col border-l border-line-solid bg-rail"
          >
            {side}
          </aside>
        ) : null}
      </div>
      {wide ? null : (
        <PhoneChat
          open={sheet}
          onOpenChange={setSheet}
          chatName={agentName ?? 'the agent'}
          unsent={unsent}
        >
          {side}
        </PhoneChat>
      )}
    </div>
  );
};
