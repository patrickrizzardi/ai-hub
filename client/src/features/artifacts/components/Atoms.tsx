import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { useAgents, useProjects } from '../../library/api/queries';
import type { FrameKind } from '@shared/validation/Artifact';

const kindChips = {
  html: { icon: 'html', words: 'HTML' },
  markdown: { icon: 'markdown', words: 'Markdown' },
  video: { icon: 'play', words: 'Video' },
  'api-exchanges': { icon: 'list', words: 'API calls' },
  screenshot: { icon: 'image', words: 'Screenshot' },
  repo: { icon: 'repo', words: 'Repo' },
} as const;

/** A frame kind in words, with its icon (never colour alone). */
export const KindChip = ({ kind }: { readonly kind: FrameKind }): ReactElement => (
  <span className="inline-flex items-center gap-[5px] rounded-chip bg-surface-2 px-[7px] py-1 text-small leading-none font-medium whitespace-nowrap text-dim ring-1 ring-line ring-inset">
    <Icon name={kindChips[kind].icon} size={12} />
    {kindChips[kind].words}
  </span>
);

const badgeLook = (earlier: boolean, outside: boolean, gone: boolean): string => {
  if (gone) {
    return 'text-dim line-through ring-[1.5px] ring-edge ring-inset';
  }
  if (outside) {
    return earlier
      ? 'text-mark-ext ring-[1.5px] ring-mark-ext-edge ring-inset'
      : 'bg-mark-ext text-on-mark-ext';
  }
  return earlier ? 'text-mark ring-[1.5px] ring-mark-edge ring-inset' : 'bg-mark text-on-mark';
};

/** A mark's number: the same pink badge on the artifact, in the list and in the composer. */
export const MarkBadge = ({
  number,
  earlier = false,
  outside = false,
  gone = false,
  className,
}: {
  readonly number: number;
  readonly outside?: boolean;
  readonly gone?: boolean;
  /** An earlier version's mark: outlined, as it is dashed on the artifact. */
  readonly earlier?: boolean;
  readonly className?: string;
}): ReactElement => (
  <span
    className={cx(
      'inline-grid h-5 min-w-5 flex-none place-items-center px-[5px] font-mono text-micro font-semibold',
      outside || gone ? 'rounded-[3px]' : 'rounded-[10px]',
      badgeLook(earlier, outside, gone),
      className,
    )}
  >
    {number}
  </span>
);

/** Initials in a ring, for an agent. */
export const AgentRing = ({ name }: { readonly name: string }): ReactElement => (
  <span
    aria-hidden="true"
    className="inline-grid size-[18px] flex-none place-items-center rounded-round bg-surface-3 font-mono text-[8px] leading-none font-semibold text-prose ring-1 ring-line-strong ring-inset"
  >
    {name
      .split(/\s+/)
      .filter((word) => word !== '')
      .slice(0, 2)
      .map((word) => word[0]?.toUpperCase() ?? '')
      .join('')}
  </span>
);

export interface ArtifactNames {
  /** The agent's name; "Deleted agent" once it is gone. */
  readonly agentName: (agentId: number | null) => string;
  readonly agentsLoading: boolean;
  /** The project's name, or null for an artifact with none. */
  readonly projectName: (projectId: number | null) => string | null;
}

/** Agent and project names from the Library's cache, for the rows and the card. */
export const useArtifactNames = (): ArtifactNames => {
  const agents = useAgents();
  const projects = useProjects();
  return {
    agentsLoading: agents.isPending,
    agentName: (agentId) => {
      if (agentId === null) {
        return 'Deleted agent';
      }
      return agents.data?.find((agent) => agent.id === agentId)?.name ?? 'Unknown agent';
    },
    projectName: (projectId) =>
      projectId === null
        ? null
        : (projects.data?.find((project) => project.id === projectId)?.name ?? 'Unknown project'),
  };
};
