import type { ReactElement, ReactNode } from 'react';

/**
 * What a section shows in place of its content while there is none to show (a clone under way or
 * failed, the editor not ready): a left-aligned block in the middle of the column, its title with
 * an optional mark beside it, a line or two, and the way forward.
 */
export const CentreNote = ({
  title,
  mark,
  description,
  action,
}: {
  readonly title: string;
  /** Beside the title, such as the clone's spinner. */
  readonly mark?: ReactNode;
  readonly description: string;
  readonly action?: ReactNode;
}): ReactElement => (
  <div className="grid min-h-60 flex-1 place-content-center justify-items-start gap-2.5 bg-region px-7 py-6">
    <h2 className="m-0 flex items-center gap-2 text-heading font-semibold tracking-[-0.01em] text-fg">
      {mark}
      {title}
    </h2>
    <p className="m-0 max-w-[52ch] text-row leading-[1.55] text-dim">{description}</p>
    {action === undefined ? null : (
      <div className="mt-1 flex flex-wrap items-center gap-2">{action}</div>
    )}
  </div>
);
