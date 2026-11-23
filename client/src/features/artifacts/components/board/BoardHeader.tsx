import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';

import { whenText } from '../ViewerHeader';

interface BoardHeaderProps {
  readonly title: string;
  readonly frameCount: number;
  readonly project: string | null;
  readonly agent: string;
  readonly updatedAt: string;
}

const chip =
  'rounded-chip bg-surface-2 px-[7px] py-1 text-small leading-none font-medium text-dim ring-1 ring-line ring-inset';

/** The board's bar: back to Boards, the title, how many frames, the project and who made it. A board has no version. */
export const BoardHeader = ({
  title,
  frameCount,
  project,
  agent,
  updatedAt,
}: BoardHeaderProps): ReactElement => (
  <div className="flex h-12 flex-none items-center gap-2.5 border-b border-line-solid bg-rail pr-3.5 pl-2.5 max-sm:gap-1.5 max-sm:pr-2 max-sm:pl-1">
    <Link
      to="/artifacts/boards"
      aria-label="Back to Boards"
      className="inline-flex items-center gap-1 rounded-control px-2 py-1.5 text-ui whitespace-nowrap text-dim no-underline hover:bg-surface-2 hover:text-fg"
    >
      <Icon name="left" size={14} />
      <span className="max-sm:hidden">Boards</span>
    </Link>
    <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong max-sm:hidden" />
    <h1 title={title} className="m-0 min-w-0 truncate text-body leading-[1.2] font-semibold">
      {title}
    </h1>
    <span className="flex flex-none items-center gap-1.5">
      <span className={`${chip} font-mono`}>
        {frameCount} {frameCount === 1 ? 'frame' : 'frames'}
      </span>
      {project === null ? null : <span className={`${chip} max-sm:hidden`}>{project}</span>}
    </span>
    <span className="flex-1" />
    <span className="text-small whitespace-nowrap text-dim max-sm:hidden">
      Made by {agent} · edited {whenText(updatedAt)}
    </span>
  </div>
);
