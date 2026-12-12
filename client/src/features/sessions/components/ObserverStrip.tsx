import type { KeyboardEvent, ReactElement } from 'react';
import { useEffect, useId, useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import { cx } from '@/lib/cx';

import { PauseGlyph } from '../../pauseAll/components/glyphs';
import type { ObserverView } from '../api/types';
import type { ObserverTone } from '../logic/observers';
import { observerLine, stripTitle, suggestionCountText, watchesLine } from '../logic/observers';

const toneText: Record<ObserverTone, string> = {
  looking: 'text-acc-2',
  idle: 'text-dim',
  paused: 'text-dim',
  failed: 'text-crit',
  finished: 'text-dim',
};

const StatusMark = ({ tone }: { readonly tone: ObserverTone }): ReactElement => {
  if (tone === 'looking') {
    return <Spinner size={12} label="Looking" />;
  }
  if (tone === 'paused') {
    return (
      <span role="img" aria-label="Paused" className="text-dim">
        <PauseGlyph size={11} />
      </span>
    );
  }
  if (tone === 'failed') {
    return <StatusDot status="crit" pulse={false} size="md" label="Last look failed" />;
  }
  if (tone === 'finished') {
    return <StatusDot status="ok" pulse={false} size="md" label="Tree finished" />;
  }
  return <StatusDot status="idle" pulse={false} size="md" label="Between looks" />;
};

interface ObserverRowProps {
  readonly id: string;
  readonly observer: ObserverView;
  readonly watchedNames: ReadonlyArray<string>;
  readonly now: number;
  readonly finished: boolean;
  readonly selected: boolean;
  readonly highlighted: boolean;
  /** How many rows below this line's marks cover, when its marks are the ones showing. */
  readonly markedBelow: number | null;
  readonly onPick: () => void;
  readonly onHover: (hovering: boolean) => void;
  readonly onResume: () => void;
}

const ObserverRow = ({
  id,
  observer,
  watchedNames,
  now,
  finished,
  selected,
  highlighted,
  markedBelow,
  onPick,
  onHover,
  onResume,
}: ObserverRowProps): ReactElement => {
  const line = observerLine(observer, watchedNames, now, finished);
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      onClick={onPick}
      onPointerEnter={(event) => onHover(event.pointerType === 'mouse')}
      onPointerLeave={() => onHover(false)}
      className={cx(
        'grid min-h-10 cursor-pointer grid-cols-[10px_14px_minmax(0,1fr)_auto] items-center gap-x-2 border-t border-line px-2.5 py-[7px] first-of-type:border-t-0 max-sm:min-h-12',
        selected ? 'bg-hover shadow-[inset_2px_0_0_var(--color-acc)]' : 'hover:bg-surface-2',
        highlighted &&
          'group-focus-visible/strip:outline-2 group-focus-visible/strip:-outline-offset-2 group-focus-visible/strip:outline-acc',
      )}
    >
      <span aria-hidden="true" className="size-2 bg-lane-teal" />
      <span className="grid size-3.5 place-items-center">
        <StatusMark tone={line.tone} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 flex-wrap items-baseline">
          <b className="mr-2 flex-none font-semibold whitespace-nowrap text-fg">
            {observer.agentName}
          </b>
          <span title={watchedNames.join(', ')} className="basis-full text-[12.5px] text-dim">
            {watchesLine(watchedNames, finished)}
            {markedBelow === null ? null : ` · ${markedBelow} marked below`}
          </span>
        </span>
        <span className={cx('font-mono text-small', toneText[line.tone])}>{line.step}</span>
      </span>
      <span className="flex items-center gap-1.5 text-small">
        {observer.pause === 'paused' ? (
          <Button
            variant="secondary"
            size="sm"
            tabIndex={-1}
            aria-label={`Resume ${observer.agentName}`}
            onClick={(event) => {
              event.stopPropagation();
              onResume();
            }}
          >
            Resume
          </Button>
        ) : (
          <span className="rounded-chip border border-lane-teal/45 px-1.5 py-px text-micro whitespace-nowrap text-lane-teal">
            {suggestionCountText(observer.suggestions)}
          </span>
        )}
      </span>
    </div>
  );
};

interface ObserverStripProps {
  readonly observers: ReadonlyArray<ObserverView>;
  /** The names of the agents an observer watches, in the order the server listed them. */
  readonly namesOf: (observer: ObserverView) => ReadonlyArray<string>;
  readonly now: number;
  /** The tree has settled and no observer is looking: the strip reads in the past tense, dimmed. */
  readonly finished: boolean;
  /** The observer whose session the pane has open, if any. */
  readonly selectedSessionId: string | null;
  /** The observer whose marks the tree shows now (hovered, highlighted or selected). */
  readonly markingSessionId: string | null;
  /** How many tree rows that observer's marks cover. */
  readonly markedBelow: number;
  readonly onSelect: (sessionId: string) => void;
  /** Told the line the pointer or the arrow keys are on, null when they leave. */
  readonly onPreview: (sessionId: string | null) => void;
  readonly onResume: (sessionId: string) => void;
}

/**
 * The strip pinned under the filter: one line per observer of this tree, each saying who it
 * watches and what it is doing. It is its own listbox, before the tree: the arrow keys move a
 * highlight (which previews that observer's marks) and Enter opens the observer.
 */
export const ObserverStrip = ({
  observers,
  namesOf,
  now,
  finished,
  selectedSessionId,
  markingSessionId,
  markedBelow,
  onSelect,
  onPreview,
  onResume,
}: ObserverStripProps): ReactElement => {
  const baseId = useId();
  const [hovered, setHovered] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const previewed = hovered ?? highlighted;
  useEffect(() => {
    onPreview(previewed);
  }, [previewed, onPreview]);
  const optionId = (sessionId: string): string => `${baseId}-${sessionId}`;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const at = observers.findIndex((observer) => observer.sessionId === highlighted);
    const last = observers.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(at + 1, last),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: last,
    };
    const move = moves[event.key];
    if (move !== undefined) {
      event.preventDefault();
      setHighlighted(observers[move]?.sessionId ?? null);
    } else if ((event.key === 'Enter' || event.key === ' ') && highlighted !== null) {
      event.preventDefault();
      onSelect(highlighted);
    }
  };
  return (
    <div
      className={cx(
        'mx-4 mb-1.5 flex-none rounded-control border border-lane-teal/45 bg-lane-teal/5',
        finished && 'opacity-60',
      )}
    >
      <div className="px-2.5 pt-1.5 pb-0.5 text-label text-lane-teal">
        {stripTitle(observers.length, finished)}
      </div>
      <div
        role="listbox"
        tabIndex={0}
        aria-label="Observers of this tree"
        {...(highlighted === null ? {} : { 'aria-activedescendant': optionId(highlighted) })}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (
            event.target === event.currentTarget &&
            highlighted === null &&
            event.currentTarget.matches(':focus-visible')
          ) {
            setHighlighted(selectedSessionId ?? observers[0]?.sessionId ?? null);
          }
        }}
        onBlur={(event) => {
          if (event.target === event.currentTarget) {
            setHighlighted(null);
          }
        }}
        className="group/strip outline-none"
      >
        {observers.map((observer) => (
          <ObserverRow
            key={observer.sessionId}
            id={optionId(observer.sessionId)}
            observer={observer}
            watchedNames={namesOf(observer)}
            now={now}
            finished={finished}
            selected={observer.sessionId === selectedSessionId}
            highlighted={observer.sessionId === highlighted}
            markedBelow={observer.sessionId === markingSessionId ? markedBelow : null}
            onPick={() => onSelect(observer.sessionId)}
            onHover={(hovering) => setHovered(hovering ? observer.sessionId : null)}
            onResume={() => onResume(observer.sessionId)}
          />
        ))}
      </div>
    </div>
  );
};

/** The header's "N observer looking" badge. */
export const ObserverLookingBadge = ({ text }: { readonly text: string }): ReactElement => (
  <Badge tone="observer">
    <span aria-hidden="true" className="size-[7px] rounded-full bg-current" />
    {text}
  </Badge>
);

/** Under the tree: how many sessions the marking observer watches that the filter hides, and the way to show them. */
export const HiddenWatchedLine = ({
  count,
  filterLabel,
  onShowAll,
}: {
  readonly count: number;
  readonly filterLabel: string;
  readonly onShowAll: () => void;
}): ReactElement => (
  <p className="m-0 flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-1.5 text-ui text-dim">
    <span>
      {count} more it watches {count === 1 ? 'is' : 'are'} hidden by {filterLabel}.
    </span>
    <Button variant="ghost" size="sm" onClick={onShowAll}>
      Show all
    </Button>
  </p>
);
