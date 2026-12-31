import type { KeyboardEvent, MouseEvent, PointerEvent, ReactElement, Ref } from 'react';

import { Icon } from '@/components/ui/Icon';
import type { MenuItem } from '@/components/ui/Menu';
import { Menu } from '@/components/ui/Menu';
import { cx } from '@/lib/cx';

const PIN_OUTLINE =
  'M10 1.8 14.2 6l-1.6.6-2.5 2.5.3 3.3-1.2 1.2L6 10.4 2.4 14 2 13.6 5.6 10 2.4 6.8l1.2-1.2 3.3.3 2.5-2.5z';

export const PinGlyph = ({
  filled,
  size,
}: {
  readonly filled: boolean;
  readonly size: number;
}): ReactElement => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinejoin="round"
    strokeLinecap="round"
  >
    <path d={PIN_OUTLINE} />
  </svg>
);

const GripGlyph = (): ReactElement => (
  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
    <circle cx="4" cy="2.5" r="1.1" />
    <circle cx="8" cy="2.5" r="1.1" />
    <circle cx="4" cy="6" r="1.1" />
    <circle cx="8" cy="6" r="1.1" />
    <circle cx="4" cy="9.5" r="1.1" />
    <circle cx="8" cy="9.5" r="1.1" />
  </svg>
);

const iconButton =
  'grid size-6 flex-none cursor-pointer place-items-center self-center rounded-control border-0 bg-transparent p-0 hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc max-sm:size-11 pointer-coarse:size-11';

export type PinMove = 'top' | 'up' | 'down' | 'bottom' | 'unpin';

interface PinGripProps {
  readonly name: string;
  readonly index: number;
  readonly count: number;
  readonly helpId: string;
  readonly controlRef: Ref<HTMLButtonElement>;
  readonly onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onKeyboardActivate: () => void;
  readonly clickWasADrag: () => boolean;
  readonly onArrow: (direction: 'up' | 'down') => void;
  readonly onEscape: () => boolean;
  readonly onMove: (move: PinMove) => void;
}

const unavailable = (label: string, isUnavailable: boolean, onSelect: () => void): MenuItem => ({
  label: isUnavailable ? <span className="text-faint">{label}</span> : label,
  busy: isUnavailable,
  onSelect,
});

const moveItems = (
  index: number,
  count: number,
  onMove: (move: PinMove) => void,
): Array<MenuItem> => {
  const first = index === 0;
  const last = index === count - 1;
  return [
    unavailable('Move to top', first, () => onMove('top')),
    unavailable('Move up', first, () => onMove('up')),
    unavailable('Move down', last, () => onMove('down')),
    unavailable('Move to bottom', last, () => onMove('bottom')),
    { label: 'Unpin', separatorBefore: true, onSelect: () => onMove('unpin') },
  ];
};

export const PinGrip = ({
  name,
  index,
  count,
  helpId,
  controlRef,
  onPointerDown,
  onKeyboardActivate,
  clickWasADrag,
  onArrow,
  onEscape,
  onMove,
}: PinGripProps): ReactElement => {
  const onClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (event.detail === 0) {
      event.preventDefault();
      onKeyboardActivate();
    } else if (clickWasADrag()) {
      event.preventDefault();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      onArrow(event.key === 'ArrowUp' ? 'up' : 'down');
    } else if (event.key === 'Escape' && onEscape()) {
      event.preventDefault();
    }
  };
  return (
    <Menu
      aria-label={`Move ${name}`}
      plain
      width="w-[168px]"
      items={moveItems(index, count, onMove)}
      trigger={
        <button
          ref={controlRef}
          type="button"
          aria-label={`Move ${name}, ${index + 1} of ${count}`}
          aria-describedby={helpId}
          onPointerDown={onPointerDown}
          onClick={onClick}
          onKeyDown={onKeyDown}
          className={cx(
            iconButton,
            'col-start-1 row-start-1 ml-0.5 cursor-grab touch-none text-dim hover:text-fg',
          )}
        >
          <GripGlyph />
        </button>
      }
    />
  );
};

export const PinToggle = ({
  name,
  pinned,
  controlRef,
  onToggle,
}: {
  readonly name: string;
  readonly pinned: boolean;
  readonly controlRef: Ref<HTMLButtonElement>;
  readonly onToggle: () => void;
}): ReactElement => (
  <button
    ref={controlRef}
    type="button"
    aria-pressed={pinned}
    aria-label={`Pin ${name}`}
    title={pinned ? 'Unpin' : 'Pin to the top'}
    onClick={onToggle}
    className={cx(
      iconButton,
      'col-start-3 row-start-1 mr-1',
      pinned ? 'text-acc hover:text-acc-2' : 'text-dim hover:text-fg',
    )}
  >
    <PinGlyph filled={pinned} size={14} />
  </button>
);

export const SaveFailedNotice = ({
  message,
  onRetry,
  onDismiss,
}: {
  readonly message: string;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}): ReactElement => {
  const action =
    'cursor-pointer border-0 bg-transparent px-0 py-0.5 text-small leading-none font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc max-sm:min-h-10 pointer-coarse:min-h-10';
  return (
    <div
      role="alert"
      className="mx-1 mt-1 mb-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 rounded-control bg-crit-soft px-2.5 py-2 text-small leading-[1.45] text-fg ring-1 ring-crit-edge ring-inset"
    >
      <span className="pt-px text-crit">
        <Icon name="close" size={12} strokeWidth={2.4} />
      </span>
      <span>Your new pin order didn’t save, so it’s back as it was. {message}</span>
      <span className="col-start-2 flex gap-2">
        <button type="button" onClick={onRetry} className={cx(action, 'text-acc')}>
          Try again
        </button>
        <button type="button" onClick={onDismiss} className={cx(action, 'text-dim')}>
          Dismiss
        </button>
      </span>
    </div>
  );
};

export const PinGripGhost = (): ReactElement => (
  <span className="col-start-1 row-start-1 ml-0.5 grid size-6 place-items-center self-center text-dim">
    <GripGlyph />
  </span>
);

export const PinToggleGhost = (): ReactElement => (
  <span className="col-start-3 row-start-1 mr-1 grid size-6 place-items-center self-center text-acc">
    <PinGlyph filled size={14} />
  </span>
);
