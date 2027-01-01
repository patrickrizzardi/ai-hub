import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Menu } from '@/components/ui/Menu';
import { openInNewTab } from '@/lib/hubPathLinks';
import { useNow } from '@/lib/clock';

import { useSessionArtifacts } from '../../artifacts/api/queries';
import { useArtifactNames } from '../../artifacts/components/Atoms';
import { updatedText } from '../../artifacts/logic/list';
import { nameText } from '../../artifacts/logic/nameLookup';
import { HeaderCountButton } from './HeaderCountButton';

const kindWords = {
  html: 'HTML',
  markdown: 'Markdown',
  video: 'Video',
  screenshot: 'Screenshot',
  'api-exchanges': 'API calls',
  repo: 'Repo file',
} as const;

/**
 * The header's way to every artifact the session and the agents below it made, as Images is to its
 * images: the count on the button, and a menu of the artifacts (title, kinds, who made it, when it
 * last changed) that opens one in its viewer. Like Images, it is absent until there is one.
 */
export const SessionArtifactsButton = ({
  sessionId,
  row = false,
}: {
  readonly sessionId: string;
  readonly row?: boolean;
}): ReactElement | null => {
  const artifacts = useSessionArtifacts(sessionId).data ?? [];
  const now = useNow();
  const names = useArtifactNames();
  const count = artifacts.length;
  if (count === 0) {
    return null;
  }
  return (
    <Menu
      aria-label="Artifacts of this session"
      align="end"
      width="w-[460px]"
      plain
      trigger={
        <HeaderCountButton
          icon="art"
          label="Artifacts"
          row={row}
          count={count}
          aria-label={`All ${plural(count, 'artifact')} made in this session`}
        />
      }
      items={artifacts.map((artifact) => ({
        label: <span className="block truncate">{artifact.title}</span>,
        detail: (
          <span className="whitespace-nowrap">
            {[
              artifact.kinds.map((kind) => kindWords[kind]).join(' + '),
              nameText(names.agentName(artifact.createdByAgentId), 'agent'),
              updatedText(artifact.updatedAt, now),
            ].join(' · ')}
          </span>
        ),
        onSelect: () => {
          openInNewTab(`/artifacts/${artifact.id}`);
        },
      }))}
    />
  );
};
