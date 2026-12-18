import type { KeyboardEvent, ReactElement } from 'react';
import { useRef } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactFrame } from '../api/types';
import { letterOf, splitLabels } from '../logic/versions';

export type ViewMode = 'tabs' | 'side';

const KIND_TAB_ICON = {
  video: 'play',
  screenshot: 'image',
  'api-exchanges': 'list',
  repo: 'repo',
} as const;

/** The count of marks still to go to the agent, in the pen's pink, on a tab or a column header. */
export const UnsentCount = ({ count }: { readonly count: number }): ReactElement | null =>
  count === 0 ? null : (
    <span
      aria-label={`${count} unsent ${count === 1 ? 'mark' : 'marks'}`}
      className="inline-flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-[9px] bg-mark px-[5px] font-mono text-micro leading-none font-semibold text-on-mark"
    >
      {count}
    </span>
  );

/** A version's name: its letter in mono when the label starts "A:", then the rest. */
export const VersionName = ({ name }: { readonly name: string }): ReactElement => {
  const { letter, text } = letterOf(name);
  return (
    <>
      {letter === null ? null : (
        <span className="font-mono text-small leading-none font-semibold">{letter}</span>
      )}
      <span className="min-w-0 truncate">{text}</span>
    </>
  );
};

interface VersionRowProps {
  readonly frames: ReadonlyArray<ArtifactFrame>;
  readonly activeId: string;
  readonly view: ViewMode;
  /** Unsent marks per frame id. */
  readonly unsentByFrame: Readonly<Record<string, number>>;
  readonly onPick: (frameId: string) => void;
  readonly onView: (view: ViewMode) => void;
  /** Side by side is not offered on a phone: one column per screen is the Tabs view. */
  readonly sideOffered: boolean;
  /** The panel the tabs control, for aria-controls. */
  readonly panelId: string;
}

/** The tab a key moves to, relative to the one in focus. */
const ARROW_STEP: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };

const switchButton =
  'inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-chip border-0 px-2.5 text-small font-medium whitespace-nowrap';

const ViewSwitch = ({
  view,
  onView,
}: {
  readonly view: ViewMode;
  readonly onView: (view: ViewMode) => void;
}): ReactElement => (
  <div
    role="group"
    aria-label="View"
    className="ml-auto inline-flex flex-none gap-0.5 self-center rounded-control bg-surface p-0.5 ring-1 ring-line ring-inset max-sm:hidden"
  >
    {(
      [
        { mode: 'tabs', label: 'Tabs', icon: 'tabs' },
        { mode: 'side', label: 'Side by side', icon: 'columns' },
      ] as const
    ).map((entry) => (
      <button
        key={entry.mode}
        type="button"
        aria-pressed={view === entry.mode}
        onClick={() => onView(entry.mode)}
        className={cx(
          switchButton,
          view === entry.mode
            ? 'bg-hover text-fg ring-1 ring-line-strong ring-inset'
            : 'bg-transparent text-dim hover:text-fg',
        )}
      >
        <Icon name={entry.icon} size={15} className={view === entry.mode ? 'text-acc' : ''} />
        {entry.label}
      </button>
    ))}
  </div>
);

/**
 * The row under the markup bar (docs/mockups/artifact-tabs.html): one tab per version in Tabs, a
 * one-line summary in Side by side, and the view switch at the right end either way. Words every
 * label shares up to " — " show once as a dim lead; a tab's tooltip holds its full label. An artifact
 * with one frame has no row. The tabs are a tablist: Left and Right move between them.
 */
export const VersionRow = ({
  frames,
  activeId,
  view,
  unsentByFrame,
  onPick,
  onView,
  sideOffered,
  panelId,
}: VersionRowProps): ReactElement | null => {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  if (frames.length < 2) {
    return null;
  }
  const { lead, names } = splitLabels(frames.map((frame) => frame.label));
  const leadText =
    lead === '' ? null : (
      <span className="self-center text-ui whitespace-nowrap text-dim max-sm:hidden">{lead}</span>
    );

  const moveFocus = (event: KeyboardEvent, from: number): void => {
    const step = ARROW_STEP[event.key];
    if (step === undefined) {
      return;
    }
    event.preventDefault();
    const next = frames[(from + step + frames.length) % frames.length];
    if (next !== undefined) {
      onPick(next.id);
      tabRefs.current.get(next.id)?.focus();
    }
  };

  return (
    <div className="flex h-10 flex-none items-stretch gap-3 border-b border-line-strong bg-region pr-3 pl-4 max-sm:h-11 max-sm:pr-0 max-sm:pl-2">
      {leadText}
      {view === 'tabs' ? (
        <div
          role="tablist"
          aria-label="Versions"
          className="flex min-w-0 [scrollbar-width:none] items-stretch gap-0.5 overflow-x-auto"
        >
          {frames.map((frame, index) => {
            const selected = frame.id === activeId;
            return (
              <button
                key={frame.id}
                ref={(node) => {
                  if (node === null) {
                    tabRefs.current.delete(frame.id);
                  } else {
                    tabRefs.current.set(frame.id, node);
                  }
                }}
                type="button"
                role="tab"
                id={`${panelId}-tab-${frame.id}`}
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                title={frame.label}
                onClick={() => onPick(frame.id)}
                onKeyDown={(event) => moveFocus(event, index)}
                className={cx(
                  '-mb-px inline-flex max-w-[360px] cursor-pointer items-center gap-2 border-0 border-b-2 px-3 text-ui whitespace-nowrap',
                  selected
                    ? 'border-acc bg-bg font-medium text-fg'
                    : 'border-transparent bg-transparent text-dim hover:bg-hover hover:text-fg',
                )}
              >
                {frame.kind === 'video' ||
                frame.kind === 'screenshot' ||
                frame.kind === 'api-exchanges' ||
                frame.kind === 'repo' ? (
                  <Icon name={KIND_TAB_ICON[frame.kind]} size={13} className="flex-none" />
                ) : null}
                <VersionName name={names[index] ?? frame.label} />
                <UnsentCount count={unsentByFrame[frame.id] ?? 0} />
              </button>
            );
          })}
        </div>
      ) : (
        <span className="min-w-0 self-center truncate text-ui text-dim">
          <b className="font-medium text-fg">{frames.length} versions</b> side by side · each
          scrolls on its own
          {frames.length > 3 ? (
            <>
              {' '}
              · <b className="font-medium text-fg">scroll sideways</b> for the rest
            </>
          ) : null}
        </span>
      )}
      {sideOffered ? <ViewSwitch view={view} onView={onView} /> : null}
    </div>
  );
};
