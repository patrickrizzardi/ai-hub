import { useQueries, useQueryClient } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';

import { InlineNotice } from '@/components/ui/InlineNotice';
import { inBackground } from '@/lib/background';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { useRequest } from '../library/api/http';
import { artifactKeys } from './api/cache';
import type { ArtifactBoard, BoardFrame } from './api/boardTypes';
import { artifactDetailOptions } from './api/queries';
import { useMoveFrame } from './api/boardQueries';
import type { ArtifactDetail } from './api/types';
import { useArtifactNames } from './components/Atoms';
import { BoardCanvas } from './components/board/BoardCanvas';
import { BoardStarters } from './components/board/BoardStarters';
import { BoardHeader } from './components/board/BoardHeader';
import type { FrameHandle } from './components/board/FrameBody';
import type { FrameMarks } from './components/board/BoardMarks';
import { BoardMarksList, BoardUnsentStrip } from './components/board/BoardMarks';
import type { SideTab } from './components/ChatSide';
import { ChatSide } from './components/ChatSide';
import type { EarlierMarks } from './components/MarkToolbar';
import { MarkToolbar } from './components/MarkToolbar';
import { PhoneChat } from './components/PhoneChat';
import type { Placement } from './logic/boardView';
import type { MarkTool } from './logic/marks';
import { revealMark } from './reveal';
import { useBoardView } from './useBoardView';
import { useLiveCues } from './useLiveCue';
import { useSessionChat } from './useSessionChat';
import { useToolKeys } from './useToolKeys';

const doNothing = (): void => undefined;

interface BoardViewerProps {
  readonly board: ArtifactBoard;
}

/**
 * The board (docs/mockups/artifact-boards.html, screen 2): the canvas of frames, the markup bar and
 * the one chat panel. Every frame's artifact is read for its content and marks; a mark belongs to
 * its frame's artifact and the version it was drawn on, and one send attaches every frame's unsent
 * marks (the chat's `boardId`).
 */
export const BoardViewer = ({ board }: BoardViewerProps): ReactElement => {
  const names = useArtifactNames();
  const request = useRequest();
  const client = useQueryClient();
  const wide = useMediaQuery('(min-width: 1024px)');
  const narrow = useMediaQuery('(max-width: 639px)');
  const [tool, setTool] = useState<MarkTool>('interact');
  const [earlier, setEarlier] = useState<EarlierMarks>('dim');
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [selectedMark, setSelectedMark] = useState<{
    artifactId: string;
    markId: number;
  } | null>(null);
  const [tab, setTab] = useState<SideTab>('chat');
  const [sheet, setSheet] = useState(false);
  const [text, setText] = useState('');
  const bridges = useRef(new Map<string, FrameHandle>());
  const moveFrame = useMoveFrame(board.id);

  const results = useQueries({
    queries: board.frames.map((frame) => artifactDetailOptions(request, frame.artifact.id)),
  });
  const details = useMemo(() => {
    const byId = new Map<string, ArtifactDetail | undefined>();
    board.frames.forEach((frame, index) => byId.set(frame.artifact.id, results[index]?.data));
    return byId;
    // `results` is a fresh array each render; its data identities are what change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.frames, ...results.map((result) => result.data)]);
  const failed = useMemo(
    () =>
      new Set(
        board.frames
          .filter((_frame, index) => results[index]?.isError === true)
          .map((frame) => frame.artifact.id),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [board.frames, ...results.map((result) => result.isError)],
  );

  const placements = useMemo(
    () => board.frames.map((frame) => ({ id: frame.artifact.id, ...frame })),
    [board.frames],
  );
  const boardView = useBoardView(placements, narrow);
  const liveIds = useLiveCues(
    Object.fromEntries(
      board.frames.map((frame) => [
        frame.artifact.id,
        details.get(frame.artifact.id)?.version ?? frame.artifact.latestVersion,
      ]),
    ),
  );

  const chat = useSessionChat(board.createdBySessionId, () => {
    for (const frame of board.frames) {
      inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(frame.artifact.id) }));
    }
  });
  useToolKeys(setTool, doNothing);

  const groups: Array<FrameMarks> = board.frames.map((frame) => {
    const detail = details.get(frame.artifact.id);
    return {
      frame,
      version: detail?.version ?? frame.artifact.latestVersion,
      marks: detail?.marks ?? [],
    };
  });
  const allMarks = groups.flatMap((group) => group.marks);
  const unsent = allMarks.filter((mark) => mark.sentAt === null).length;
  const earlierCount = groups.reduce(
    (total, group) => total + group.marks.filter((mark) => mark.version < group.version).length,
    0,
  );

  const place = useCallback(
    (frame: BoardFrame, placement: Placement, settled: () => void): void => {
      const patch = {
        ...(placement.x === frame.x ? {} : { x: placement.x }),
        ...(placement.y === frame.y ? {} : { y: placement.y }),
        ...(placement.width === frame.width ? {} : { width: placement.width }),
        ...(placement.height === frame.height ? {} : { height: placement.height }),
      };
      if (Object.keys(patch).length === 0) {
        settled();
        return;
      }
      moveFrame.mutate({ artifactId: frame.artifact.id, placement: patch }, { onSettled: settled });
    },
    // `mutate` is stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [moveFrame.mutate],
  );

  const selectMark = (artifactId: string, markId: number): void => {
    setSelectedMark({ artifactId, markId });
    setSelectedFrameId(artifactId);
    boardView.zoomToFrame(artifactId);
    const mark = details.get(artifactId)?.marks.find((candidate) => candidate.id === markId);
    const handle = bridges.current.get(artifactId);
    const artifact = details.get(artifactId);
    if (mark !== undefined && handle !== undefined && artifact !== undefined) {
      revealMark(
        {
          kind: artifact.kind,
          bridge: handle.bridge,
          canvasRef: handle.scroller,
          documentRef: handle.documentRef,
        },
        mark,
      );
    }
    setSheet(false);
  };
  const markDrawn = (artifactId: string, markId: number): void => {
    setSelectedMark({ artifactId, markId });
    setTab('marks');
  };

  const agentName =
    chat.open.session === undefined ? null : names.agentName(chat.open.session.agentId);

  const side = (
    <ChatSide
      source={{ boardId: board.id }}
      totalMarks={allMarks.length}
      unsentMarks={unsent}
      marksPanel={
        <BoardMarksList
          groups={groups}
          selected={selectedMark}
          onSelectMark={selectMark}
          onZoomToFrame={(artifactId) => {
            setSelectedFrameId(artifactId);
            boardView.zoomToFrame(artifactId);
          }}
        />
      }
      intro={board.frames.length === 0 ? <BoardStarters onPick={setText} /> : undefined}
      strip={
        <BoardUnsentStrip
          groups={groups}
          onSelectMark={(artifactId, markId) => {
            selectMark(artifactId, markId);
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
        title={board.title}
        frameCount={board.frames.length}
        project={names.projectName(board.projectId)}
        agent={names.agentName(board.createdByAgentId)}
        updatedAt={board.updatedAt}
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col bg-region">
          <MarkToolbar
            tool={tool}
            onTool={setTool}
            earlier={earlier}
            onEarlier={setEarlier}
            earlierCount={earlierCount}
            total={allMarks.length}
            unsent={unsent}
            disabled={board.frames.length === 0}
          />
          {moveFrame.isError ? (
            <div className="px-3 pt-2">
              <InlineNotice tone="warn" boxed>
                The frame could not be moved: {moveFrame.error.message}
              </InlineNotice>
            </div>
          ) : null}
          <BoardCanvas
            board={board}
            details={details}
            failed={failed}
            boardView={boardView}
            tool={tool}
            earlier={earlier}
            selectedFrameId={selectedFrameId}
            selectedMark={selectedMark}
            narrow={narrow}
            liveIds={liveIds}
            bridges={bridges}
            onSelectFrame={setSelectedFrameId}
            onMarkSaved={markDrawn}
            onMarkSelect={(artifactId, markId) => {
              setSelectedMark({ artifactId, markId });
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
