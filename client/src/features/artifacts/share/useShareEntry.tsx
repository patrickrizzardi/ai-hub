import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import type { ArtifactDetail } from '../api/types';
import type { SideTab } from '../components/ChatSide';
import type { ViewMode } from '../components/VersionRow';
import type { ArtifactShare } from './api';
import { currentShareOf, useArtifactShares } from './api';
import { sharesToPublish } from './logic/linkState';
import { PublicBand } from './PublicBand';
import { ShareScreen } from './ShareScreen';
import { ShareTab } from './ShareTab';
import { ShareTag } from './ShareTag';

interface ShareEntryInput {
  readonly artifact: ArtifactDetail;
  readonly wide: boolean;
  readonly view: ViewMode;
  readonly onTab: (tab: SideTab) => void;
  readonly onView: (view: ViewMode) => void;
  readonly onShowMark: (frameId: string, markId: number) => void;
}

export interface ShareEntry {
  readonly share: ArtifactShare | null;
  readonly inPanel: boolean;
  readonly open: () => void;
  readonly band: ReactElement | null;
  readonly screen: ReactElement | null;
  readonly behind: ReadonlyArray<ArtifactShare>;
  readonly side: { readonly tag: ReactNode; readonly panel: ReactNode } | null;
}

export const useShareEntry = ({
  artifact,
  wide,
  view,
  onTab,
  onView,
  onShowMark,
}: ShareEntryInput): ShareEntry => {
  const [screenOpen, setScreenOpen] = useState(false);
  const query = useArtifactShares(artifact.id);
  const share = currentShareOf(query.data);
  const inPanel = wide && view !== 'side';
  const open = (): void => {
    if (wide) {
      onView('tabs');
      onTab('share');
    } else {
      setScreenOpen(true);
    }
  };
  const body = (
    <ShareTab
      artifact={{
        id: artifact.id,
        title: artifact.title,
        latestVersion: artifact.latestVersion,
        outsideMarks: artifact.marks.filter((mark) => mark.source === 'external').length,
        marks: artifact.marks,
        versions: artifact.versions,
      }}
      shares={query}
      onShowMark={onShowMark}
    />
  );
  const publicShare = share?.status === 'active' && share.access === 'public' ? share : null;
  return {
    share,
    behind: sharesToPublish(query.data),
    inPanel,
    open,
    band:
      publicShare === null ? null : (
        <PublicBand share={publicShare} latestVersion={artifact.latestVersion} onManage={open} />
      ),
    screen:
      screenOpen && !wide ? (
        <ShareScreen onBack={() => setScreenOpen(false)}>{body}</ShareScreen>
      ) : null,
    side: wide ? { tag: <ShareTag share={share} />, panel: body } : null,
  };
};
