import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

interface ZoomControlsProps {
  readonly zoom: number;
  readonly empty: boolean;
  readonly frameSelected: boolean;
  readonly onFitAll: () => void;
  readonly onZoomToFrame: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onReset: () => void;
}

const button =
  'inline-flex min-h-7 min-w-7 cursor-pointer items-center justify-center gap-1.5 rounded-chip border-0 bg-transparent px-2 text-ui font-medium whitespace-nowrap text-dim hover:enabled:bg-surface-2 hover:enabled:text-fg disabled:cursor-not-allowed disabled:opacity-45 max-sm:min-h-10 max-sm:min-w-10';

const Kbd = ({ children }: { readonly children: string }): ReactElement => (
  <kbd className="rounded-chip px-1 py-0.5 font-mono text-micro text-dim ring-1 ring-line ring-inset max-sm:hidden">
    {children}
  </kbd>
);

/** The zoom group floating at the canvas's bottom right (docs/mockups/artifact-boards.html). */
export const ZoomControls = ({
  zoom,
  empty,
  frameSelected,
  onFitAll,
  onZoomToFrame,
  onZoomOut,
  onZoomIn,
  onReset,
}: ZoomControlsProps): ReactElement => (
  <div
    role="toolbar"
    aria-label="Zoom"
    className="absolute right-3 bottom-3 z-[4] inline-flex items-center gap-1 rounded-control bg-surface-2 p-1 shadow-[inset_0_0_0_1px_var(--color-line-strong),0_8px_24px_rgba(0,0,0,0.45)]"
  >
    <div className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 ring-1 ring-line ring-inset">
      <button type="button" className={button} disabled={empty} onClick={onFitAll}>
        <Icon name="fullscreen" size={14} />
        <span className="max-sm:hidden">Fit all</span>
        <Kbd>⇧1</Kbd>
      </button>
      <button
        type="button"
        className={`${button} max-sm:hidden`}
        disabled={empty || !frameSelected}
        onClick={onZoomToFrame}
      >
        Zoom to frame
        <Kbd>⇧2</Kbd>
      </button>
    </div>
    <div className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 ring-1 ring-line ring-inset">
      <button
        type="button"
        aria-label="Zoom out"
        className={button}
        disabled={empty}
        onClick={onZoomOut}
      >
        −
      </button>
      <button
        type="button"
        title="Back to 100%"
        className={`${button} min-w-[58px] font-mono text-fg ring-1 ring-line-strong ring-inset`}
        disabled={empty}
        onClick={onReset}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        className={button}
        disabled={empty}
        onClick={onZoomIn}
      >
        +
      </button>
    </div>
  </div>
);
