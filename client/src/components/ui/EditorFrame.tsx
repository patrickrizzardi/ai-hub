import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

interface EditorFrameProps {
  readonly title: ReactNode;
  /** The item's id, as ItemId's header form, right after the title; left out for a new item. */
  readonly titleId?: ReactNode;
  /** One dim line under the title, or a row of chips. */
  readonly subtitle?: ReactNode;
  /** The SaveState, top right. */
  readonly status?: ReactNode;
  /** Buttons beside the save state. */
  readonly actions?: ReactNode;
  /** A TabsList, under the head. */
  readonly tabs?: ReactNode;
  /** The foot's left-hand note, such as "4 changes staged across 3 agents". */
  readonly footNote?: ReactNode;
  /** The foot's buttons; the foot shows only when there are some. */
  readonly footActions?: ReactNode;
  /**
   * The body. It fills what is left and never makes the page scroll: long lists scroll inside
   * their own box, and only a window too short for the fields themselves scrolls the body.
   */
  readonly children: ReactNode;
  /** Extra room around the body's contents; off for a body that lays out its own padding. */
  readonly padded?: boolean;
}

/**
 * The one-screen editor shell: a head (title, save state, actions), optional tabs, a body that
 * fills the rest, and a foot (note and actions). Settings are split into tabs, never one long
 * scroll.
 */
export const EditorFrame = ({
  title,
  titleId,
  subtitle,
  status,
  actions,
  tabs,
  footNote,
  footActions,
  children,
  padded = true,
}: EditorFrameProps): ReactElement => (
  <div className="flex h-full min-h-0 flex-col">
    <header className="flex flex-none items-center justify-between gap-3 px-5 pt-4">
      <div className="grid min-w-0 gap-1.5">
        {/* wraps: on a phone the id drops under the title instead of squeezing it to a few letters */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h2 className="m-0 max-w-full min-w-0 truncate text-title font-semibold tracking-[-0.015em]">
            {title}
          </h2>
          {titleId}
        </div>
        {subtitle === undefined ? null : (
          <div className="truncate text-ui leading-normal text-dim">{subtitle}</div>
        )}
      </div>
      <div className="flex flex-none items-center gap-3">
        {status}
        {actions}
      </div>
    </header>
    {tabs === undefined ? (
      <div className="h-3 flex-none" />
    ) : (
      <div className="mt-3 flex-none">{tabs}</div>
    )}
    <div
      className={cx(
        'flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto',
        padded && 'px-5 pt-[18px] pb-[18px]',
      )}
    >
      {children}
    </div>
    {footActions === undefined ? null : (
      <footer className="flex flex-none items-center justify-end gap-2 border-t border-line px-5 py-3">
        <span className="flex-1 text-label text-dim">{footNote}</span>
        {footActions}
      </footer>
    )}
  </div>
);
