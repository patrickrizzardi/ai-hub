import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Kbd } from '@/components/ui/Kbd';
import { menuSurface } from '@/components/ui/Menu';
import { Tooltip } from '@/components/ui/Tooltip';

/* The edge buttons of a canvas: zoom at the bottom left, shortcuts at the top right. */

// a flat, square-cornered 30px button, so the group reads as one bar
const cell = 'h-[30px]! min-w-[30px]! rounded-none! px-[9px]! text-ui!';

interface ZoomControlsProps {
  readonly k: number;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onReset: () => void;
  readonly onFit: () => void;
}

export const ZoomControls = ({
  k,
  onZoomOut,
  onZoomIn,
  onReset,
  onFit,
}: ZoomControlsProps): ReactElement => (
  <div
    data-canvas-control
    role="group"
    aria-label="Zoom"
    className="absolute bottom-3 left-3 z-20 flex items-center overflow-hidden rounded-control bg-rail ring-1 ring-line-solid ring-inset"
  >
    <Tooltip
      content={
        <>
          Zoom out <Kbd>Ctrl</Kbd> <Kbd>−</Kbd>
        </>
      }
    >
      <Button variant="ghost" size="sm" aria-label="Zoom out" className={cell} onClick={onZoomOut}>
        −
      </Button>
    </Tooltip>
    <Tooltip
      content={
        <>
          Reset to 100% <Kbd>Ctrl</Kbd> <Kbd>0</Kbd>
        </>
      }
    >
      <Button
        variant="ghost"
        size="sm"
        className={`${cell} min-w-[54px]! font-mono! tabular-nums`}
        onClick={onReset}
      >
        {Math.round(k * 100)}%
      </Button>
    </Tooltip>
    <Tooltip
      content={
        <>
          Zoom in <Kbd>Ctrl</Kbd> <Kbd>=</Kbd>
        </>
      }
    >
      <Button variant="ghost" size="sm" aria-label="Zoom in" className={cell} onClick={onZoomIn}>
        +
      </Button>
    </Tooltip>
    <i className="my-1.5 w-px self-stretch bg-line-solid" />
    <Tooltip
      content={
        <>
          Fit everything <Kbd>Shift</Kbd> <Kbd>1</Kbd>
        </>
      }
    >
      <Button variant="ghost" size="sm" className={cell} onClick={onFit}>
        Fit
      </Button>
    </Tooltip>
  </div>
);

export interface ShortcutRow {
  readonly label: string;
  readonly keys: ReactNode;
}

export interface ShortcutGroup {
  readonly title: string;
  readonly rows: ReadonlyArray<ShortcutRow>;
}

const keys = (...names: Array<string>): ReactElement => (
  <>
    {names.map((name) => (
      <Kbd key={name}>{name}</Kbd>
    ))}
  </>
);

const moveAround: ShortcutGroup = {
  title: 'Move around',
  rows: [
    { label: 'Pan', keys: 'Drag empty canvas' },
    {
      label: 'Pan with the keyboard',
      keys: (
        <>
          {keys('Space')} drag, or {keys('←', '↑', '→', '↓')}
        </>
      ),
    },
    { label: 'Pan with a trackpad or wheel', keys: 'Scroll' },
  ],
};

const zoom: ShortcutGroup = {
  title: 'Zoom',
  rows: [
    { label: 'Zoom toward the pointer', keys: <>{keys('Ctrl')} scroll</> },
    {
      label: 'Zoom in and out',
      keys: (
        <>
          {keys('Ctrl', '=')} {keys('Ctrl', '−')}
        </>
      ),
    },
    { label: 'Back to 100%', keys: keys('Ctrl', '0') },
    { label: 'Fit everything', keys: keys('Shift', '1') },
  ],
};

/**
 * The "?" button and the list of shortcuts it opens: the canvas's own, then the page's extras. On a
 * canvas where a drag on empty space selects (`dragPans` off) the row saying it pans is left out.
 */
export const ShortcutsPopover = ({
  extra,
  dragPans,
}: {
  readonly extra: ReadonlyArray<ShortcutGroup>;
  readonly dragPans: boolean;
}): ReactElement => (
  <RadixPopover.Root>
    <Tooltip content="Keyboard shortcuts">
      <RadixPopover.Trigger asChild>
        <Button
          data-canvas-control
          variant="ghost"
          size="sm"
          aria-label="Keyboard shortcuts"
          className="absolute top-3 right-3 z-20 h-[30px]! min-w-[30px]! bg-rail! px-[9px]! text-ui! ring-1! ring-line-solid! ring-inset!"
        >
          ?
        </Button>
      </RadixPopover.Trigger>
    </Tooltip>
    <RadixPopover.Portal>
      <RadixPopover.Content
        data-canvas-control
        align="end"
        side="bottom"
        sideOffset={6}
        aria-label="Keyboard shortcuts"
        className={`${menuSurface} z-30 max-h-[70vh] w-[360px] max-w-[calc(100vw-24px)] overflow-auto px-3.5 pt-3 pb-2 text-label`}
      >
        {[
          dragPans
            ? moveAround
            : {
                ...moveAround,
                // a canvas whose plain drag selects pans with the right or middle button instead
                rows: moveAround.rows.map((row) =>
                  row.label === 'Pan'
                    ? { ...row, keys: 'Right-button or middle-button drag' }
                    : row,
                ),
              },
          zoom,
          ...extra,
        ].map((group) => (
          <section key={group.title} className="mb-2">
            <h4 className="m-0 mb-1.5 text-micro font-medium tracking-[0.06em] text-faint uppercase">
              {group.title}
            </h4>
            <dl className="m-0 grid gap-1.5">
              {group.rows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-baseline justify-between gap-3.5 text-dim"
                >
                  <dt>{row.label}</dt>
                  <dd className="m-0 flex flex-wrap justify-end gap-1 text-fg">{row.keys}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="m-0 mb-1.5 text-small leading-normal text-dim">
          On a Mac, use ⌘ where this says Ctrl.
        </p>
      </RadixPopover.Content>
    </RadixPopover.Portal>
  </RadixPopover.Root>
);
