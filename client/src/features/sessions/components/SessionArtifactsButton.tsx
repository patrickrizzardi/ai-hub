import type { ReactElement } from 'react';
import { useNavigate } from 'react-router';

import { Menu } from '@/components/ui/Menu';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';

import { useSessionArtifacts } from '../../artifacts/api/queries';
import { useArtifactNames } from '../../artifacts/components/Atoms';
import { updatedText } from '../../artifacts/logic/list';
import { HeaderCountButton } from './HeaderCountButton';

const kindWords = {
  html: 'HTML',
  markdown: 'Markdown',
  video: 'Video',
  screenshot: 'Screenshot',
  repo: 'Repo file',
} as const;

/**
 * The header's way to every artifact the session and the agents below it made, as Images is to its
 * images: the count on the button, and a menu of the artifacts (title, kinds, who made it, when it
 * last changed) that opens one in its viewer. Like Images, it is absent until there is one.
 */
export const SessionArtifactsButton = ({
  sessionId,
}: {
  readonly sessionId: string;
}): ReactElement | null => {
  const artifacts = useSessionArtifacts(sessionId).data ?? [];
  const navigate = useNavigate();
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
          count={count}
          aria-label={`All ${count} ${count === 1 ? 'artifact' : 'artifacts'} made in this session`}
        />
      }
      items={artifacts.map((artifact) => ({
        label: <span className="block truncate">{artifact.title}</span>,
        detail: (
          <span className="whitespace-nowrap">
            {[
              artifact.kinds.map((kind) => kindWords[kind]).join(' + '),
              names.agentName(artifact.createdByAgentId),
              updatedText(artifact.updatedAt, now),
            ].join(' · ')}
          </span>
        ),
        onSelect: () => inBackground(Promise.resolve(navigate(`/artifacts/${artifact.id}`))),
      }))}
    />
  );
};
