import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ProjectLoad } from '../logic/projectLoad';
import { sentenceEnd } from './sentenceEnd';
import { TryAgain } from './PullNote';

type FailedLoad = Extract<ProjectLoad, { readonly kind: 'failed' }>;

interface FailedProjectsProps {
  readonly failed: ReadonlyArray<FailedLoad>;
  readonly onRetry: (projectId: number) => void;
}

export const FailedProjects = ({ failed, onRetry }: FailedProjectsProps): ReactElement | null =>
  failed.length === 0 ? null : (
    <div className="grid gap-2">
      {failed.map((load) => (
        <div
          key={load.project.id}
          role="alert"
          className="flex flex-wrap items-center gap-2.5 rounded-control bg-panel px-3.5 py-2.5 text-ui text-prose ring-1 ring-crit-edge ring-inset max-sm:grid max-sm:grid-cols-[auto_1fr] max-sm:items-start"
        >
          <Icon name="warn" size={15} className="text-crit" />
          <span>
            <b className="font-semibold text-fg">{load.project.name}</b> could not be read:{' '}
            {sentenceEnd(load.message)} Its pull requests are left out.
          </span>
          <span className="ml-auto max-sm:col-span-2 max-sm:ml-0 max-sm:justify-self-start">
            <TryAgain onRetry={() => onRetry(load.project.id)} />
          </span>
        </div>
      ))}
    </div>
  );
