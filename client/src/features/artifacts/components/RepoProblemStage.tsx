import { useQueryClient } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { inBackground } from '@/lib/background';

import { artifactKeys } from '../api/cache';
import type { RepoLink } from '../api/types';
import { READ_FAILED_PROBLEM, repoProblemNote } from '../logic/proofFrames';

interface RepoProblemStageProps {
  readonly artifactId: string;
  readonly repo: RepoLink | null;
}

export const RepoProblemStage = ({ artifactId, repo }: RepoProblemStageProps): ReactElement => {
  const client = useQueryClient();
  const note = repo === null ? null : repoProblemNote(repo);
  return (
    <div role="status" className="grid size-full place-items-center bg-region p-4">
      <div className="w-full max-w-[560px]">
        <div className="flex items-center gap-2 text-heading font-semibold text-fg">
          <Icon name="warn" size={16} className="text-warn" />
          This frame’s file can’t be shown
        </div>
        {repo?.problem === undefined || repo.problem === null ? null : (
          <>
            <div className="mt-1.5 mb-2.5 text-ui text-dim">The hub said why, word for word:</div>
            <div className="rounded-control bg-surface-2 px-3 py-2.5 font-mono text-label leading-normal break-words text-fg ring-1 ring-warn-hair ring-inset">
              {repo.problem}
            </div>
          </>
        )}
        {note === null ? null : (
          <div className="mt-2.5 text-ui leading-normal text-dim">{note}</div>
        )}
        {repo?.problem === READ_FAILED_PROBLEM ? (
          <div className="mt-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                inBackground(
                  client.invalidateQueries({ queryKey: artifactKeys.detail(artifactId) }),
                )
              }
            >
              <Icon name="retry" size={13} />
              Try again
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
};
