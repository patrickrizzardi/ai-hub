import { useQueryClient } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { useAllSessions } from '../sessions/api/queries';
import type { SessionView } from '../sessions/api/types';
import { createLiveStore } from '../sessions/logic/liveStore';
import { useOpenSession } from '../sessions/useOpenSession';
import { useSessionActions } from '../sessions/useSessionActions';
import { artifactKeys } from './api/cache';
import { useAddMark } from './api/queries';
import type { ArtifactDetail, MarkShape } from './api/types';
import type { ElementReport, FrameBridge, FrameMetrics } from './components/ArtifactFrame';
import { ArtifactFrame } from './components/ArtifactFrame';
import { MarkBadge, useArtifactNames } from './components/Atoms';
import type { SideTab } from './components/ChatSide';
import { ChatSide } from './components/ChatSide';
import { CommentPopover } from './components/CommentPopover';
import type { DrawnMark } from './components/MarkOverlay';
import { MarkOverlay } from './components/MarkOverlay';
import type { EarlierMarks } from './components/MarkToolbar';
import { MarkToolbar } from './components/MarkToolbar';
import { ViewerHeader } from './components/ViewerHeader';
import { describeElement } from './logic/describeElement';
import type { MarkTool, Point } from './logic/marks';
import { anchorOf, badgeOf, toolInfos, unsentOf } from './logic/marks';

/** How long "Updated live" shows after an agent's new version. */
const LIVE_CUE_MS = 10_000;
/** The Markdown overlay reaches this far past the reading column on each side, so marks can hang off it. */
const MARKDOWN_BLEED = 24;
/** How much of the page is kept above and left of a mark when it is scrolled to. */
const SCROLL_MARGIN = { x: 200, y: 150 };

interface Draft {
  readonly shape: MarkShape;
  /** The version the mark is drawn on, fixed when it was drawn even if an agent updates meanwhile. */
  readonly version: number;
  /** What the page says is under the mark; null until it answers. */
  readonly element: ElementReport | null;
}

const toolOfKey = (key: string): MarkTool | null =>
  toolInfos.find((info) => info.key.toLowerCase() === key.toLowerCase())?.tool ?? null;

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

/** True from an agent's new version until the cue has been shown for LIVE_CUE_MS. */
const useLiveCue = (version: number): boolean => {
  const previous = useRef<number | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const before = previous.current;
    previous.current = version;
    if (before === null || version <= before) {
      return undefined;
    }
    setLive(true);
    const timer = setTimeout(() => setLive(false), LIVE_CUE_MS);
    return (): void => clearTimeout(timer);
  }, [version]);
  return live;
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
  const client = useQueryClient();
  const names = useArtifactNames();
  const wide = useMediaQuery('(min-width: 1024px)');
  const narrow = useMediaQuery('(max-width: 639px)');
  const live = useLiveCue(artifact.version);
  const [tool, setTool] = useState<MarkTool>('interact');
  const [earlier, setEarlier] = useState<EarlierMarks>('dim');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<SideTab>('chat');
  const [picked, setPicked] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [text, setText] = useState('');
  const [metrics, setMetrics] = useState<FrameMetrics | null>(null);
  const bridge = useRef<FrameBridge | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const document = useRef<HTMLDivElement>(null);
  const addMark = useAddMark(artifact.id);

  // the chat: the session that made the artifact unless Chief picks another
  const sessions = useAllSessions();
  const every: ReadonlyArray<SessionView> = sessions.data ?? [];
  const madeBy = every.find((session) => session.id === artifact.createdBySessionId)?.id ?? null;
  const newest = [...every]
    .filter((session) => session.parentSessionId === null && !session.retired)
    .sort(
      (a, b) => Date.parse(b.lastRunAt ?? b.updatedAt) - Date.parse(a.lastRunAt ?? a.updatedAt),
    )[0]?.id;
  const sessionId = picked ?? madeBy ?? newest ?? null;
  const [store] = useState(createLiveStore);
  const open = useOpenSession(sessionId);
  const actions = useSessionActions({
    store,
    follow: open.follow,
    entries: open.entries,
    draftId: null,
    // the hub took the marks with the message (or gave them back): read which are sent now
    onAnswered: () =>
      inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(artifact.id) })),
  });
  const agentName = (session: SessionView): string => names.agentName(session.agentId);
  const projectName = (session: SessionView): string =>
    session.noProject ? 'no project' : (names.projectName(session.projectId) ?? 'no project');

  const { marks } = artifact;
  const unsent = unsentOf(marks);
  const earlierCount = marks.filter((mark) => mark.version < artifact.version).length;
  const nextNumber = Math.max(0, ...marks.map((mark) => mark.number)) + 1;
  const scroll: Point =
    artifact.kind === 'html' && metrics !== null
      ? { x: metrics.scrollX, y: metrics.scrollY }
      : { x: 0, y: 0 };

  const drawn: Array<DrawnMark> = marks
    .filter((mark) => earlier === 'dim' || mark.version >= artifact.version)
    .map((mark) => ({
      key: String(mark.id),
      number: mark.number,
      shape: mark.shape,
      earlierTag: mark.version < artifact.version ? `v${mark.version}` : null,
      selected: mark.id === selectedId,
      draft: false,
    }));
  if (draft !== null) {
    drawn.push({
      key: 'draft',
      number: nextNumber,
      shape: draft.shape,
      earlierTag: null,
      selected: false,
      draft: true,
    });
  }

  // keys: V, O, A, F, C pick a tool and Escape returns to Interact, unless a box has the keys
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) {
        return;
      }
      if (event.key === 'Escape') {
        setTool('interact');
        setDraft(null);
        return;
      }
      const next = toolOfKey(event.key);
      if (next !== null) {
        setTool(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return (): void => window.removeEventListener('keydown', onKey);
  }, []);

  /** The element under a point of the artifact document, asked of the frame or read from the page. */
  const elementAt = async (point: Point): Promise<ElementReport> => {
    if (artifact.kind === 'html') {
      const report = await bridge.current?.elementAt(point.x - scroll.x, point.y - scroll.y);
      return report ?? { selector: null, snippet: null };
    }
    const box = document.current?.getBoundingClientRect();
    if (box === undefined) {
      return { selector: null, snippet: null };
    }
    const found = globalThis.document
      .elementsFromPoint(box.left - MARKDOWN_BLEED + point.x, box.top + point.y)
      .find((element) => document.current?.contains(element) && !(element instanceof SVGElement));
    return found === undefined ? { selector: null, snippet: null } : describeElement(found);
  };

  const onShape = (shape: MarkShape): void => {
    addMark.reset();
    setDraft({ shape, version: artifact.version, element: null });
    void elementAt(anchorOf(shape)).then((element) =>
      setDraft((held) => (held !== null && held.shape === shape ? { ...held, element } : held)),
    );
  };

  const save = (comment: string): void => {
    if (draft === null) {
      return;
    }
    addMark.mutate(
      {
        version: draft.version,
        shape: draft.shape,
        comment,
        elementSelector: draft.element?.selector ?? null,
        elementSnippet: draft.element?.snippet ?? null,
      },
      {
        onSuccess: (mark) => {
          setDraft(null);
          setSelectedId(mark.id);
        },
      },
    );
  };

  const selectKey = (key: string): void => {
    if (key !== 'draft') {
      setSelectedId(Number(key));
      setTab('marks');
    }
  };

  /** Selects a mark from the list and shows it on the artifact. */
  const reveal = (id: number): void => {
    setSelectedId(id);
    const mark = marks.find((candidate) => candidate.id === id);
    if (mark === undefined) {
      return;
    }
    const at = badgeOf(mark.shape);
    if (artifact.kind === 'html') {
      bridge.current?.scrollTo(
        Math.max(0, at.x - SCROLL_MARGIN.x),
        Math.max(0, at.y - SCROLL_MARGIN.y),
      );
    } else if (canvas.current !== null && document.current !== null) {
      const top =
        document.current.getBoundingClientRect().top -
        canvas.current.getBoundingClientRect().top +
        canvas.current.scrollTop;
      canvas.current.scrollTo({ top: Math.max(0, top + at.y - SCROLL_MARGIN.y) });
    }
    if (!wide) {
      setSheet(false);
    }
  };

  const popoverAt = (): { left: string; top: string } => {
    const at = anchorOf(draft?.shape ?? { type: 'pin', points: [{ x: 0, y: 0 }] });
    const bleed = artifact.kind === 'markdown' ? MARKDOWN_BLEED : 0;
    return {
      left: `clamp(8px, ${at.x - scroll.x + 40 - bleed}px, calc(100% - 336px))`,
      top: `max(8px, ${at.y - scroll.y - 40}px)`,
    };
  };
  const popover =
    draft === null ? null : (
      <CommentPopover
        key={`${draft.shape.type}-${draft.shape.points.length}-${draft.shape.points[0]?.x}`}
        number={nextNumber}
        shape={draft.shape.type}
        version={draft.version}
        element={draft.element}
        saving={addMark.isPending}
        problem={addMark.isError ? addMark.error.message : null}
        onSave={save}
        onDiscard={() => setDraft(null)}
        className={narrow ? 'fixed inset-x-2 bottom-[72px] !w-auto' : ''}
      />
    );
  /** The popover beside its mark; on a phone it docks above the chat bar instead. */
  const placedPopover =
    popover === null ? null : narrow ? (
      popover
    ) : (
      <div className="absolute z-[5]" style={popoverAt()}>
        {popover}
      </div>
    );

  const overlay = (className: string): ReactElement => (
    <MarkOverlay
      marks={drawn}
      tool={tool}
      scroll={scroll}
      locked={draft !== null}
      onShape={onShape}
      onSelect={selectKey}
      onLockedPointer={() => setDraft(null)}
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
      onSelectMark={reveal}
      tab={tab}
      onTab={setTab}
      sessions={every}
      madeBySessionId={madeBy}
      sessionId={sessionId}
      onPickSession={setPicked}
      open={open}
      store={store}
      actions={actions}
      agentName={agentName}
      projectName={projectName}
      draft={text}
      onDraftChange={setText}
    />
  );
  const chatName = open.session === undefined ? 'the agent' : agentName(open.session);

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
            earlierCount={earlierCount}
            total={marks.length}
            unsent={unsent.length}
          />
          {artifact.kind === 'html' ? (
            <div className="relative min-h-0 flex-1 p-5 max-sm:p-0">
              <div
                ref={document}
                className="relative size-full overflow-hidden rounded-control ring-1 ring-line-strong max-sm:rounded-none max-sm:ring-0"
              >
                <ArtifactFrame
                  html={artifact.content}
                  title={artifact.title}
                  bridgeRef={bridge}
                  onMetrics={setMetrics}
                />
                {overlay('inset-0 size-full')}
                {placedPopover}
              </div>
            </div>
          ) : (
            <div ref={canvas} className="relative min-h-0 flex-1 overflow-auto p-5 max-sm:p-0">
              <div
                ref={document}
                className="relative mx-auto max-w-[760px] px-2 pt-2 pb-10 max-sm:px-3"
              >
                <Markdown source={artifact.content} />
                {overlay('top-0 -left-6 h-full w-[calc(100%+3rem)]')}
                {placedPopover}
              </div>
            </div>
          )}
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
        <>
          <div className="flex flex-none items-center gap-2.5 border-t border-line-solid bg-rail px-2.5 py-2">
            <Button
              variant="secondary"
              aria-expanded={sheet}
              onClick={() => setSheet(true)}
              className="min-h-11 flex-1 justify-start"
            >
              <Icon name="chat" size={14} />
              Chat with {chatName}
              {unsent.length > 0 ? (
                <span className="ml-auto inline-flex items-center gap-1.5 text-label text-mark">
                  <MarkBadge number={unsent.length} />
                  to attach
                </span>
              ) : null}
            </Button>
          </div>
          {sheet ? (
            <>
              <div
                aria-hidden="true"
                onClick={() => setSheet(false)}
                className="fixed inset-0 z-20 bg-scrim"
              />
              <div
                role="dialog"
                aria-label="Chat"
                className={cx(
                  'fixed inset-x-0 bottom-0 z-30 flex h-[78%] flex-col rounded-t-sheet bg-rail shadow-float ring-1 ring-line-strong ring-inset',
                )}
              >
                <div className="flex items-center gap-2 px-3.5 pt-2">
                  <b className="mt-2 text-body font-semibold">Chat</b>
                  <Button
                    variant="ghost"
                    iconOnly
                    aria-label="Close chat"
                    onClick={() => setSheet(false)}
                    className="ml-auto size-11"
                  >
                    <Icon name="close" size={16} />
                  </Button>
                </div>
                {side}
              </div>
            </>
          ) : null}
        </>
      )}
    </div>
  );
};
