import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

export type PageView = 'artifacts' | 'boards';

interface PageHeadProps {
  readonly view: PageView;
  /** null while loading. */
  readonly counts: { readonly artifacts: number | null; readonly boards: number | null };
  readonly search: ReactElement;
}

const tabs: ReadonlyArray<{
  readonly view: PageView;
  readonly label: string;
  readonly to: string;
  readonly icon: 'art' | 'layers';
}> = [
  { view: 'artifacts', label: 'Artifacts', to: '/artifacts', icon: 'art' },
  { view: 'boards', label: 'Boards', to: '/artifacts/boards', icon: 'layers' },
];

/** The Artifacts page's head: the Artifacts | Boards switch (URL tabs, each with its count), the intro text and the search. */
export const PageHead = ({ view, counts, search }: PageHeadProps): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line bg-region px-5 pt-3.5 pb-3 max-sm:px-4">
    <nav
      aria-label="Artifacts and boards"
      className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 ring-1 ring-line ring-inset"
    >
      {tabs.map((tab) => {
        const selected = tab.view === view;
        const count = counts[tab.view];
        return (
          <Link
            key={tab.view}
            to={tab.to}
            aria-current={selected ? 'page' : undefined}
            className={cx(
              'inline-flex items-center gap-1.5 rounded-chip px-3 py-1.5 text-heading font-semibold no-underline max-sm:text-body',
              selected
                ? 'bg-hover text-fg shadow-[inset_0_-2px_0_var(--color-acc)]'
                : 'text-dim hover:text-fg',
            )}
          >
            <Icon name={tab.icon} size={14} className={selected ? 'text-acc' : ''} />
            {tab.label}
            {count === null ? null : (
              <span className="font-mono text-ui font-medium text-dim">{count}</span>
            )}
          </Link>
        );
      })}
    </nav>
    <p className="m-0 min-w-[240px] flex-1 text-ui leading-normal text-dim max-sm:order-3 max-sm:basis-full">
      {view === 'artifacts' ? (
        <>
          Pages and documents your agents made with{' '}
          <span className="font-mono">artifact_create</span>. Open one to mark it up and talk to the
          agent about it.
        </>
      ) : (
        <>
          Boards your agents made with <span className="font-mono">artifact_board_create</span>:
          several artifacts side by side on one canvas, with one chat.
        </>
      )}
    </p>
    {search}
  </div>
);
