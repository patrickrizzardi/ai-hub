import type { ReactElement } from 'react';
import { useState } from 'react';

import type { SortState } from '@/lib/sort';

import { useProjectArtifacts } from './api/queries';
import { useArtifactRows } from './api/useArtifactRows';
import { ArtifactList } from './components/ArtifactList';
import type { SharingFilter } from './logic/list';
import { defaultSort, visibleRows } from './logic/list';

const noSharingFilter: SharingFilter = new Set();

/**
 * A project's Artifacts tab: the Artifacts page's own list, holding only this project's artifacts
 * (GET /artifacts?projectId=). The Projects page holds the library socket that keeps it live.
 */
export const ProjectArtifacts = ({ projectId }: { readonly projectId: number }): ReactElement => {
  const artifacts = useProjectArtifacts(projectId);
  const [sort, setSort] = useState<SortState>(defaultSort);
  const rows = useArtifactRows(artifacts.data);
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-region">
      <ArtifactList
        query={artifacts}
        rows={rows}
        hideProject
        shown={visibleRows(rows, { project: 'all', sharing: noSharingFilter, query: '' }, sort)}
        sort={sort}
        onSortChange={setSort}
      />
    </div>
  );
};
