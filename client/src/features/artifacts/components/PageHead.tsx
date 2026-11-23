import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

interface PageHeadProps {
  /** null while loading. */
  readonly count: number | null;
  readonly search: ReactElement;
}

/** The Artifacts page's head: the title with its count, the intro text and the search. */
export const PageHead = ({ count, search }: PageHeadProps): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line bg-region px-5 pt-3.5 pb-3 max-sm:px-4">
    <h1 className="m-0 inline-flex items-center gap-1.5 text-heading font-semibold max-sm:text-body">
      <Icon name="art" size={14} className="text-acc" />
      Artifacts
      {count === null ? null : (
        <span className="font-mono text-ui font-medium text-dim">{count}</span>
      )}
    </h1>
    <p className="m-0 min-w-[240px] flex-1 text-ui leading-normal text-dim max-sm:order-3 max-sm:basis-full">
      Pages and documents your agents made with <span className="font-mono">artifact_create</span>,
      each a canvas of labelled frames. Open one to mark it up and talk to the agent about it.
    </p>
    {search}
  </div>
);
