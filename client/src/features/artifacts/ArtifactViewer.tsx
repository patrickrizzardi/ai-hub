import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import type { ArtifactDetail } from './api/types';
import type { FrameBridge, FrameMetrics } from './components/ArtifactFrame';
import { useArtifactNames } from './components/Atoms';
import type { SideTab } from './components/ChatSide';
import { ChatSide } from './components/ChatSide';
import { CommentPopover } from './components/CommentPopover';
import type { DrawnMark } from './components/MarkOverlay';
import { MarkOverlay } from './components/MarkOverlay';
import type { EarlierMarks } from './components/MarkToolbar';
import { MarkToolbar } from './components/MarkToolbar';
import { PhoneChat } from './components/PhoneChat';
import { ViewerHeader } from './components/ViewerHeader';
import { ViewerStage } from './components/ViewerStage';
import type { MarkTool, Point } from './logic/marks';
import { anchorOf, unsentOf } from './logic/marks';
import { revealMark } from './reveal';
import type { Draft, MarkDraftState } from './useMarkDraft';
import { MARKDOWN_BLEED, useMarkDraft } from './useMarkDraft';
import { useLiveCue } from './useLiveCue';
import { useSessionChat } from './useSessionChat';
import { useToolKeys } from './useToolKeys';
import { useMediaQuery } from '@/lib/useMediaQuery';

const NO_SCROLL: Point = { x: 0, y: 0 };

/** The marks to draw: all, or only the current version's when earlier ones are hidden. */
const markShapes = (
  artifact: ArtifactDetail,
  earlier: EarlierMarks,
  selectedId: number | null,
  drawing: { readonly draft: Draft | null; readonly nextNumber: number },
): Array<DrawnMark> => {
  const drawn: Array<DrawnMark> = artifact.marks
    .filter((mark) => earlier === 'dim' || mark.version >= artifact.version)
    .map((mark) => ({
      key: String(mark.id),
      number: mark.number,
      shape: mark.shape,
      earlierTag: mark.version < artifact.version ? `v${mark.version}` : null,
      selected: mark.id === selectedId,
      draft: false,
    }));
  if (drawing.draft !== null) {
    drawn.push({
      key: 'draft',
      number: drawing.nextNumber,
      shape: drawing.draft.shape,
      earlierTag: null,
      selected: false,
      draft: true,
    });
  }
  return drawn;
};

/** Where the comment box sits beside its mark, clamped inside the artifact's box. */
const popoverPlace = (
  draft: Draft,
  kind: ArtifactDetail['kind'],
  scroll: Point,
): { left: string; top: string } => {
  const at = anchorOf(draft.shape);
  const bleed = kind === 'markdown' ? MARKDOWN_BLEED : 0;
  return {
    left: `clamp(8px, ${at.x - scroll.x + 40 - bleed}px, calc(100% - 336px))`,
    top: `max(8px, ${at.y - scroll.y - 40}px)`,
  };
};

interface PopoverProps {
  readonly marking: MarkDraftState;
  readonly narrow: boolean;
  readonly kind: ArtifactDetail['kind'];
  readonly scroll: Point;
}

/** The comment box of a mark just drawn: beside the mark, or docked above the chat bar on a phone. */
const MarkPopover = ({ marking, narrow, kind, scroll }: PopoverProps): ReactElement | null => {
  const { draft } = marking;
  if (draft === null) {
    return null;
  }
  const box = (
    <CommentPopover
      key={`${draft.shape.type}-${draft.shape.points.length}-${draft.shape.points[0]?.x}`}
      number={marking.nextNumber}
      shape={draft.shape.type}
      version={draft.version}
      element={draft.element}
      saving={marking.saving}
      problem={marking.problem}
      onSave={marking.save}
      onDiscard={marking.discard}
      className={narrow ? 'fixed inset-x-2 bottom-[72px] !w-auto' : ''}
    />
  );
  return narrow ? (
    box
  ) : (
    <div className="absolute z-[5]" style={popoverPlace(draft, kind, scroll)}>
      {box}
    </div>
  );
};

interface ArtifactViewerProps {
  readonly artifact: ArtifactDetail;
}

/**
 * The viewer (docs/mockups/artifacts.html, screen 2): the artifact, the markup bar and overlay, and
 * the chat and marks panel. The artifact is the latest version; marks stay pinned to the version
 * they were made on. Coordinates of a mark are the artifact document's own pixels, with the frame's
 * scroll added, so a mark lines up whatever the window size or scroll.
 */
export const ArtifactViewer = ({ artifact }: ArtifactViewerProps): ReactElement => {
  const names = useArtifactNames();
  const wide = useMediaQuery('(min-width: 1024px)');
  const narrow = useMediaQuery('(max-width: 639px)');
  const live = useLiveCue(artifact.version);
  const [tool, setTool] = useState<MarkTool>('interact');
  const [earlier, setEarlier] = useState<EarlierMarks>('dim');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tab, setTab] = useState<SideTab>('chat');
  const [sheet, setSheet] = useState(false);
  const [text, setText] = useState('');
  const [metrics, setMetrics] = useState<FrameMetrics | null>(null);
  const bridge = useRef<FrameBridge | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  const chat = useSessionChat(artifact.id, artifact.createdBySessionId);

  const { marks } = artifact;
  const unsent = unsentOf(marks);
  const scroll: Point =
    artifact.kind === 'html' && metrics !== null
      ? { x: metrics.scrollX, y: metrics.scrollY }
      : NO_SCROLL;
  const marking = useMarkDraft({
    artifact,
    bridge,
    documentRef,
    scroll,
    onSaved: setSelectedId,
  });
  useToolKeys(setTool, marking.discard);

  const agentName =
    chat.open.session === undefined ? null : names.agentName(chat.open.session.agentId);
  const selectMark = (markId: number): void => {
    setSelectedId(markId);
    const mark = marks.find((candidate) => candidate.id === markId);
    if (mark !== undefined) {
      revealMark({ kind: artifact.kind, bridge, canvasRef, documentRef }, mark);
    }
    setSheet(false);
  };
  const selectOnArtifact = (key: string): void => {
    if (key !== 'draft') {
      setSelectedId(Number(key));
      setTab('marks');
    }
  };

  const overlay = (className: string): ReactElement => (
    <MarkOverlay
      marks={markShapes(artifact, earlier, selectedId, marking)}
      tool={tool}
      scroll={scroll}
      locked={marking.draft !== null}
      onShape={marking.draw}
      onSelect={selectOnArtifact}
      onLockedPointer={marking.discard}
      {...(artifact.kind === 'html'
        ? { onWheel: (x: number, y: number) => bridge.current?.scrollBy(x, y) }
        : {})}
      className={className}
    />
  );

  const side = (
    <ChatSide
      artifactId={artifact.id}
      version={artifact.version}
      marks={marks}
      selectedMarkId={selectedId}
      onSelectMark={selectMark}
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
      <ViewerHeader
        artifact={artifact}
        project={names.projectName(artifact.projectId)}
        agent={names.agentName(artifact.createdByAgentId)}
        live={live}
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col bg-region">
          <MarkToolbar
            tool={tool}
            onTool={setTool}
            earlier={earlier}
            onEarlier={setEarlier}
            earlierCount={marks.filter((mark) => mark.version < artifact.version).length}
            total={marks.length}
            unsent={unsent.length}
          />
          <ViewerStage
            artifact={artifact}
            bridge={bridge}
            documentRef={documentRef}
            canvasRef={canvasRef}
            onMetrics={setMetrics}
            overlay={overlay}
            popover={
              <MarkPopover marking={marking} narrow={narrow} kind={artifact.kind} scroll={scroll} />
            }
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
          unsent={unsent.length}
        >
          {side}
        </PhoneChat>
      )}
    </div>
  );
};
