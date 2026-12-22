import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import { cx } from '@/lib/cx';
import { useElementSize } from '@/lib/useElementSize';

import type { ArtifactDetail, ArtifactFrame, MarkShape } from '../api/types';
import { COLUMN_MIN_WIDTH, fitScale } from '../logic/versions';
import type { NameLookup } from '../logic/nameLookup';
import type { HeadStanding } from '../logic/proofFrames';
import { ApiExchangesPane } from './ApiExchangesPane';
import { FramePane } from './FramePane';
import type { Reveal } from './FramePane';
import { ProofMetaStrip } from './ProofMetaStrip';
import { RepoSourceStrip } from './RepoSourceStrip';
import { UnsentCount, VersionName } from './VersionRow';
import { VideoPane } from './VideoPane';

/** What both views pass to every pane. */
export interface PaneProps {
  readonly artifact: ArtifactDetail;
  readonly tool: Parameters<typeof FramePane>[0]['tool'];
  readonly earlier: Parameters<typeof FramePane>[0]['earlier'];
  readonly selectedMark: { readonly frameId: string; readonly markId: number } | null;
  readonly reveal: Reveal | null;
  readonly locked: boolean;
  readonly narrow: boolean;
  readonly onDrafting: Parameters<typeof FramePane>[0]['onDrafting'];
  readonly onLockedPointer: () => void;
  readonly onMarkSaved: (frameId: string, markId: number) => void;
  readonly onMarkSelect: (frameId: string, markId: number) => void;
  readonly redraw: {
    readonly frameId: string;
    readonly markId: number;
    readonly shape: MarkShape | null;
  } | null;
  readonly onRedrawn: (shape: MarkShape) => void;
}

const olderVersionOf = (artifact: ArtifactDetail): number | null =>
  artifact.version < artifact.latestVersion ? artifact.version : null;

interface MediaReading {
  readonly onDuration: (seconds: number) => void;
  readonly onImageSize: (size: { width: number; height: number }) => void;
}

interface PanePlace {
  readonly box: { readonly width: number; readonly height: number };
  readonly scale: number;
}

const paneOf = (
  shared: PaneProps,
  frame: ArtifactFrame,
  { box, scale }: PanePlace,
  reading?: MediaReading,
): ReactElement => {
  if (frame.kind === 'api-exchanges') {
    return <ApiExchangesPane key={frame.id} frame={frame} />;
  }
  if (frame.kind === 'video') {
    return (
      <VideoPane
        key={frame.id}
        frame={frame}
        {...(reading === undefined ? {} : { onDuration: reading.onDuration })}
      />
    );
  }
  return (
    <FramePane
      key={frame.id}
      artifact={shared.artifact}
      frame={frame}
      marks={shared.artifact.marks.filter((mark) => mark.frameId === frame.id)}
      box={box}
      scale={scale}
      tool={shared.tool}
      earlier={shared.earlier}
      selectedMarkId={shared.selectedMark?.frameId === frame.id ? shared.selectedMark.markId : null}
      reveal={shared.reveal}
      locked={shared.locked}
      narrow={shared.narrow}
      onDrafting={shared.onDrafting}
      onLockedPointer={shared.onLockedPointer}
      onMarkSaved={shared.onMarkSaved}
      onMarkSelect={shared.onMarkSelect}
      redraw={shared.redraw?.frameId === frame.id ? shared.redraw : null}
      onRedrawn={shared.onRedrawn}
      {...(reading === undefined ? {} : { onImageSize: reading.onImageSize })}
    />
  );
};

interface TabsStageProps {
  readonly shared: PaneProps;
  readonly frame: ArtifactFrame;
  /** Present when the artifact has tabs: the tab panel's id and the tab that labels it. */
  readonly panel: { readonly id: string; readonly labelledBy: string } | null;
  readonly proofFacts: ProofFacts;
}

export interface ProofFacts {
  readonly agentName: NameLookup | null;
  readonly standing: HeadStanding;
  readonly newestHeadSha: string | null;
}

/** Tabs: the selected version fills the viewer at the viewer's width and scrolls inside. */
export const TabsStage = ({ shared, frame, panel, proofFacts }: TabsStageProps): ReactElement => {
  const area = useRef<HTMLDivElement>(null);
  const box = useElementSize(area);
  const [duration, setDuration] = useState<number | null>(null);
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
  const { proof } = shared.artifact;
  const media = frame.kind === 'video' || frame.kind === 'screenshot';
  return (
    <div
      {...(panel === null
        ? {}
        : { role: 'tabpanel', id: panel.id, 'aria-labelledby': panel.labelledBy })}
      className="flex min-h-0 flex-1 flex-col"
    >
      {frame.repo === null ? null : (
        <RepoSourceStrip repo={frame.repo} olderVersion={olderVersionOf(shared.artifact)} />
      )}
      <div ref={area} className="relative min-h-0 flex-1 bg-bg">
        {paneOf(
          shared,
          frame,
          { box, scale: 1 },
          { onDuration: setDuration, onImageSize: setImageSize },
        )}
      </div>
      {media && proof !== null ? (
        <ProofMetaStrip
          frame={frame}
          proof={proof}
          agentName={proofFacts.agentName}
          durationSeconds={frame.kind === 'video' ? duration : null}
          imageSize={frame.kind === 'screenshot' ? imageSize : null}
          standing={proofFacts.standing}
          newestHeadSha={proofFacts.newestHeadSha}
        />
      ) : null}
    </div>
  );
};

interface ColumnProps {
  readonly shared: PaneProps;
  readonly frame: ArtifactFrame;
  readonly name: string;
  readonly pageWidth: number;
  readonly active: boolean;
  readonly unsent: number;
  readonly onActivate: (frameId: string) => void;
}

const Column = ({
  shared,
  frame,
  name,
  pageWidth,
  active,
  unsent,
  onActivate,
}: ColumnProps): ReactElement => {
  const body = useRef<HTMLDivElement>(null);
  const box = useElementSize(body);
  const scale = fitScale(box.width, pageWidth);
  return (
    <section
      aria-label={frame.label}
      style={{ minWidth: COLUMN_MIN_WIDTH }}
      className="flex min-w-0 flex-1 basis-[320px] flex-col"
    >
      <button
        type="button"
        aria-pressed={active}
        title={frame.label}
        onClick={() => onActivate(frame.id)}
        className={cx(
          'flex h-8 w-full flex-none cursor-pointer items-center gap-2 rounded-t-control border border-b-0 bg-surface px-2 text-left text-ui whitespace-nowrap',
          active
            ? 'border-acc-edge text-fg shadow-[inset_0_2px_0_var(--color-acc)]'
            : 'border-line-strong text-prose',
        )}
      >
        <VersionName name={name} />
        <UnsentCount count={unsent} />
        {scale === null ? null : (
          <span className="ml-auto flex-none font-mono text-micro leading-none font-medium text-dim">
            {Math.round(scale * 100)}%
          </span>
        )}
      </button>
      {frame.repo === null ? null : (
        <RepoSourceStrip repo={frame.repo} olderVersion={olderVersionOf(shared.artifact)} />
      )}
      <div
        ref={body}
        className={cx(
          'relative min-h-0 flex-1 overflow-hidden rounded-b-control border bg-black',
          active ? 'border-acc-edge' : 'border-line-strong',
        )}
      >
        {scale === null ? null : paneOf(shared, frame, { box, scale })}
      </div>
    </section>
  );
};

interface SideStageProps {
  readonly shared: PaneProps;
  readonly frames: ReadonlyArray<ArtifactFrame>;
  /** Each frame's label as the version row shows it, by frame id. */
  readonly names: Readonly<Record<string, string>>;
  readonly activeId: string;
  readonly unsentByFrame: Readonly<Record<string, number>>;
  readonly onActivate: (frameId: string) => void;
}

/**
 * Side by side: equal columns, each page drawn at the widest version's width and scaled to fit its
 * column, so every column shares one scale and the versions compare like for like. Each column
 * scrolls on its own; columns keep COLUMN_MIN_WIDTH and the row scrolls sideways past what fits.
 */
export const SideStage = ({
  shared,
  frames,
  names,
  activeId,
  unsentByFrame,
  onActivate,
}: SideStageProps): ReactElement => {
  const pageWidth = Math.max(...frames.map((frame) => frame.width));
  return (
    <div className="relative min-h-0 flex-1 overflow-x-auto overflow-y-hidden bg-bg">
      <div className="flex h-full min-w-min gap-3 p-3">
        {frames.map((frame) => (
          <Column
            key={frame.id}
            shared={shared}
            frame={frame}
            name={names[frame.id] ?? frame.label}
            pageWidth={pageWidth}
            active={frame.id === activeId}
            unsent={unsentByFrame[frame.id] ?? 0}
            onActivate={onActivate}
          />
        ))}
      </div>
    </div>
  );
};
