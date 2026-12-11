import type { KeyboardEvent, PointerEvent, ReactElement } from 'react';

import type { LineKind } from '@/components/canvas/LineLayer';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { ownerLabel, SEAT_H, SEAT_W } from '../logic/chart';

/** What a seat looks like while a line is dragged out: the start, a drop that works, or one that does not. */
export type LinkRole =
  | { readonly role: 'source'; readonly kind: LineKind }
  | {
      readonly role: 'target';
      readonly kind: LineKind;
      readonly ok: boolean;
      /** The pointer is over this seat now. */
      readonly current: boolean;
    };

export type HandleSide = 'bottom' | 'left' | 'right';

interface BaseProps {
  readonly x: number;
  readonly y: number;
  readonly selected: boolean;
  readonly dragging: boolean;
  /** This seat is in a fault, shown red while a seat is dragged. */
  readonly bad: boolean;
  readonly link: LinkRole | null;
  /** Alt is held: the side handles draw an observe line. */
  readonly observing?: boolean;
  readonly onPress: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onHandle: (side: HandleSide, event: PointerEvent<HTMLElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

interface SeatNodeProps extends BaseProps {
  readonly id: number;
  readonly name: string;
  readonly model: string;
  readonly maxRunning: number | null;
  /** No delegate line in or out: the seat is attached to nothing. */
  readonly unattached: boolean;
}

/** The owner takes a press to select it, a drag from its bottom handle to draw an owner line, and a drop to refuse one. */
interface OwnerProps extends Pick<
  BaseProps,
  'x' | 'y' | 'selected' | 'link' | 'onPress' | 'onKeyDown'
> {
  /** The account's name; empty when it has none. */
  readonly name: string;
  readonly onHandle: (event: PointerEvent<HTMLElement>) => void;
}

const handleBase =
  'absolute z-[5] hidden size-[11px] cursor-crosshair rounded-round bg-region before:absolute before:-inset-[7px] before:content-[""] group-hover/seat:block';

type Shown = 'hover' | 'always' | 'never';
const showClass: Record<Shown, string> = { always: 'block!', never: 'hidden!', hover: '' };

/* The bottom handle, in the delegate line's colour: a seat's delegates, or the owner's seats. */
const BottomHandle = ({
  shown,
  tip,
  onPointerDown,
}: {
  readonly shown: Shown;
  readonly tip: string;
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
}): ReactElement => (
  <i
    data-handle="bottom"
    title={tip}
    onPointerDown={onPointerDown}
    className={cx(
      handleBase,
      'bottom-[-6px] left-1/2 -ml-[5.5px] shadow-[inset_0_0_0_1.5px_var(--color-line-delegate)] hover:bg-line-delegate',
      showClass[shown],
    )}
  />
);

/* The three handles: the bottom one delegates, the side ones consult, each in its line's colour. */
const Handles = ({
  shown,
  observing,
  onHandle,
}: {
  readonly shown: Shown;
  readonly observing: boolean;
  readonly onHandle: BaseProps['onHandle'];
}): ReactElement => {
  const show = showClass[shown];
  return (
    <>
      <BottomHandle
        shown={shown}
        tip="Drag from here onto a seat to delegate work to it"
        onPointerDown={(event) => onHandle('bottom', event)}
      />
      {(['left', 'right'] as const).map((side) => (
        <i
          key={side}
          data-handle={side}
          title="Drag to consult · hold Alt to observe"
          onPointerDown={(event) => onHandle(side, event)}
          className={cx(
            handleBase,
            'top-1/2 -mt-[5.5px]',
            observing
              ? 'shadow-[inset_0_0_0_1.5px_var(--color-line-observe)] after:border-[1.5px] after:border-dotted after:border-line-observe hover:bg-line-observe/40'
              : 'shadow-[inset_0_0_0_1.5px_var(--color-line-consult)] after:border after:border-dashed after:border-line-consult hover:bg-line-consult/40',
            side === 'left' ? 'left-[-6px]' : 'right-[-6px]',
            'after:absolute after:inset-[3px] after:rounded-round after:content-[""]',
            show,
          )}
        />
      ))}
    </>
  );
};

const targetOn: Record<LineKind, string> = {
  delegate:
    'bg-surface shadow-[inset_0_0_0_1px_var(--color-line-delegate),inset_2px_0_0_var(--color-line-delegate)]',
  consult:
    'bg-surface shadow-[inset_0_0_0_1px_var(--color-line-consult),inset_2px_0_0_var(--color-line-consult)]',
  observe:
    'bg-surface shadow-[inset_0_0_0_1px_var(--color-line-observe),inset_2px_0_0_var(--color-line-observe)]',
};

const targetNear: Record<LineKind, string> = {
  delegate: 'bg-surface shadow-[inset_0_0_0_1.5px_var(--color-line-delegate)]',
  consult: 'bg-surface shadow-[inset_0_0_0_1.5px_var(--color-line-consult)]',
  observe: 'bg-surface shadow-[inset_0_0_0_1.5px_var(--color-line-observe)]',
};

const sourceOn: Record<LineKind, string> = {
  delegate:
    'bg-hover shadow-[inset_0_0_0_1px_var(--color-line-delegate),inset_2px_0_0_var(--color-line-delegate)]',
  consult:
    'bg-hover shadow-[inset_0_0_0_1px_var(--color-line-consult),inset_2px_0_0_var(--color-line-consult)]',
  observe:
    'bg-hover shadow-[inset_0_0_0_1px_var(--color-line-observe),inset_2px_0_0_var(--color-line-observe)]',
};

const surface = (
  props: Pick<BaseProps, 'link' | 'selected' | 'dragging' | 'bad'> & {
    readonly unattached?: boolean;
  },
): string => {
  const { link, selected, dragging, bad, unattached = false } = props;
  if (link?.role === 'target') {
    if (!link.ok && link.current) {
      return 'bg-crit/10 shadow-[inset_0_0_0_1px_var(--color-crit)]';
    }
    if (!link.ok) {
      return 'bg-surface opacity-35 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)]';
    }
    return link.current ? targetOn[link.kind] : targetNear[link.kind];
  }
  if (link?.role === 'source') {
    return sourceOn[link.kind];
  }
  if (bad && dragging) {
    return 'bg-crit/10 shadow-[inset_0_0_0_1px_var(--color-crit)]';
  }
  if (unattached) {
    return selected || dragging ? 'bg-hover' : 'bg-transparent';
  }
  if (selected) {
    return 'bg-hover shadow-[inset_2px_0_0_var(--color-acc),inset_0_0_0_1px_rgb(255_255_255/0.14)]';
  }
  return cx(
    dragging ? 'bg-hover' : 'bg-surface hover:bg-surface-2',
    'shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)]',
  );
};

const handlesFor = (link: LinkRole | null, selected: boolean): Shown => {
  if (link !== null) {
    return link.role === 'source' ? 'always' : 'never';
  }
  return selected ? 'always' : 'hover';
};

/* The tag at the right of a seat's second row: unattached, else its running cap, else nothing. */
const SeatTag = ({
  unattached,
  maxRunning,
}: {
  readonly unattached: boolean;
  readonly maxRunning: number | null;
}): ReactElement | null => {
  if (unattached) {
    return (
      <Tooltip content="Attached to nothing. Drag a line from You or another seat's bottom handle onto it to attach it.">
        <Badge tabIndex={0} tone="neutral" size="sm" mono className="ml-auto">
          unattached
        </Badge>
      </Tooltip>
    );
  }
  if (maxRunning === null) {
    return null;
  }
  return (
    <Tooltip content={`Cap: at most ${maxRunning} sessions of this seat run at once.`}>
      <Badge tabIndex={0} tone="neutral" size="sm" mono className="ml-auto">
        cap {maxRunning}
      </Badge>
    </Tooltip>
  );
};

/** An agent definition placed in the chart: its name, model and running cap, with a handle on three sides. */
export const SeatNode = (props: SeatNodeProps): ReactElement => {
  const { id, name, model, maxRunning, unattached, x, y, selected } = props;
  const { onPress, onHandle, onKeyDown, link, observing = false } = props;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${name} seat`}
      aria-pressed={selected}
      data-seat={id}
      onPointerDown={onPress}
      onKeyDown={onKeyDown}
      style={{ left: x, top: y, width: SEAT_W, height: SEAT_H }}
      className={cx(
        'group/seat absolute z-[2] cursor-pointer overflow-visible rounded-control outline-none focus-visible:ring-1 focus-visible:ring-acc',
        surface(props),
      )}
    >
      {unattached ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-control border border-dashed border-faint"
        />
      ) : null}
      <div className="flex h-[30px] items-center px-[9px]">
        <b className="min-w-0 flex-1 truncate text-label leading-none font-medium">{name}</b>
      </div>
      <div className="flex h-[22px] items-center gap-1.5 px-2.5 font-mono text-micro text-faint">
        <span>{model}</span>
        <SeatTag unattached={unattached} maxRunning={maxRunning} />
      </div>
      <Handles shown={handlesFor(link, selected)} observing={observing} onHandle={onHandle} />
    </div>
  );
};

/** The owner: the user, where owner lines start. It has a bottom handle and no side ones. */
export const OwnerNode = (props: OwnerProps): ReactElement => {
  const { x, y, selected, link, name, onPress, onHandle, onKeyDown } = props;
  const label = ownerLabel(name);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${label}, the owner`}
      aria-pressed={selected}
      data-seat="owner"
      onPointerDown={onPress}
      onKeyDown={onKeyDown}
      style={{ left: x, top: y, width: SEAT_W, height: SEAT_H }}
      className={cx(
        'group/seat absolute z-[2] flex cursor-default items-center gap-[9px] overflow-visible rounded-control px-2.5 whitespace-nowrap outline-none focus-visible:ring-1 focus-visible:ring-acc',
        surface({ selected, link, dragging: false, bad: false }),
      )}
    >
      <span className="rounded-round ring-1 ring-acc ring-inset">
        <Avatar {...(name.trim() === '' ? {} : { name })} />
      </span>
      <div className="grid min-w-0 gap-1">
        <b className="truncate text-ui leading-[1.2] font-medium">{label}</b>
        <small className="font-mono text-micro leading-[1.2] text-faint">you · owner</small>
      </div>
      <BottomHandle
        shown={handlesFor(link, selected)}
        tip="Drag from here onto a seat to make it report to you"
        onPointerDown={onHandle}
      />
    </div>
  );
};
