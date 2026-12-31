import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { cx } from '@/lib/cx';

import type { ArtifactDetail } from '../api/types';
import type { NameLookup } from '../logic/nameLookup';
import { nameText, unreadNameText } from '../logic/nameLookup';
import { Button } from '@/components/ui/Button';
import { KindChip } from './Atoms';
import { LINK_CLASS } from '@/components/ui/linkClass';

/** Today's time, else the day: "14:27" or "20 Nov". */
const whenText = (iso: string): string => {
  const at = new Date(iso);
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

interface ViewerHeaderProps {
  readonly artifact: ArtifactDetail;
  readonly project: NameLookup | null;
  readonly agent: NameLookup;
  /** The agent pushed a new version a moment ago. */
  readonly live: boolean;
  readonly shared: 'public' | 'email' | null;
  readonly onShare: (() => void) | null;
}

/**
 * The viewer's bar (docs/mockups/artifact-tabs.html): back to the list, the title, what it is, its
 * version and the project, and who made it. After an agent's update the version chip turns cyan and
 * says so for a few seconds (the chip keeps the new number, so nothing depends on catching the cue).
 */
export const ViewerHeader = ({
  artifact,
  project,
  agent,
  live,
  shared,
  onShare,
}: ViewerHeaderProps): ReactElement => (
  <div className="flex h-12 flex-none items-center gap-2.5 border-b border-line-solid bg-rail pr-3.5 pl-2.5 max-sm:gap-1.5 max-sm:pr-2 max-sm:pl-1">
    <Link
      to="/artifacts"
      aria-label="Back to Artifacts"
      className="inline-flex items-center gap-1 rounded-control px-2 py-1.5 text-ui whitespace-nowrap text-dim no-underline hover:bg-surface-2 hover:text-fg"
    >
      <Icon name="left" size={14} />
      <span className="max-sm:hidden">Artifacts</span>
    </Link>
    <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong max-sm:hidden" />
    <h1
      title={artifact.title}
      className="m-0 min-w-0 truncate text-body leading-[1.2] font-semibold"
    >
      {artifact.title}
    </h1>
    <span className="flex-none">
      <ItemId id={artifact.id} kind="artifact" />
    </span>
    <span className="flex flex-none items-center gap-1.5">
      <span className="flex items-center gap-1.5 max-sm:hidden">
        {artifact.kinds.map((kind) => (
          <KindChip key={kind} kind={kind} />
        ))}
        {project === null ? null : (
          <span className="rounded-chip bg-surface-2 px-[7px] py-1 text-small leading-none font-medium text-dim ring-1 ring-line ring-inset">
            {nameText(project, 'project')}
          </span>
        )}
      </span>
      <span
        title={`Version ${artifact.version}, latest`}
        className={cx(
          'rounded-chip px-[7px] py-1 font-mono text-small leading-none font-medium ring-1 ring-inset',
          live ? 'bg-acc-soft text-acc ring-acc-edge' : 'bg-surface-2 text-fg ring-line',
        )}
      >
        v{artifact.version}
        <span className="max-sm:hidden"> · latest</span>
      </span>
      {live ? (
        <span
          role="status"
          className="inline-flex items-center gap-1.5 text-small whitespace-nowrap text-acc"
        >
          <span aria-hidden="true" className="size-[7px] animate-pulse-dot rounded-round bg-acc" />
          <span className="max-sm:hidden">Updated live · just now</span>
          <span className="sm:hidden">Updated</span>
        </span>
      ) : null}
    </span>
    <span className="flex-1" />
    {artifact.proof === null ? (
      <span className="text-small whitespace-nowrap text-dim max-sm:hidden">
        {agent.status === 'known' ? `Made by ${agent.name}` : unreadNameText(agent, 'agent')} ·
        updated {whenText(artifact.updatedAt)}
      </span>
    ) : (
      <>
        <span
          title="The hub recorded this. No agent tool can create, edit or remove this frame."
          className="inline-flex items-center gap-[5px] rounded-chip bg-ok-soft px-[7px] py-1 text-small whitespace-nowrap text-ok ring-1 ring-ok-edge ring-inset"
        >
          <Icon name="shield" size={12} />
          <span className="max-sm:sr-only">Recorded by the hub</span>
        </span>
        <span className="text-small whitespace-nowrap text-dim max-sm:hidden">
          {whenText(artifact.proof.recordedAt)}
        </span>
        {artifact.proof.prNumber !== null && artifact.projectId !== null ? (
          <Link
            to={`/projects/${artifact.projectId}/pulls/${artifact.proof.prNumber}`}
            className={cx(LINK_CLASS, 'text-small whitespace-nowrap')}
          >
            Open PR proof ›
          </Link>
        ) : null}
      </>
    )}
    {onShare === null ? null : (
      <Button
        variant={shared === 'public' ? 'warn-outline' : 'secondary'}
        size="sm"
        onClick={onShare}
        className="flex-none max-sm:min-h-11"
      >
        <Icon name={shared === 'email' ? 'users' : 'globe'} size={13} />
        Share
      </Button>
    )}
    {artifact.kinds.includes('html') ? (
      <span
        title="Runs in a sandboxed frame: its scripts cannot read the hub’s cookies or call its API."
        className="inline-flex items-center gap-[5px] text-small whitespace-nowrap text-dim max-sm:hidden"
      >
        <Icon name="lock" size={13} />
        Sandboxed
      </span>
    ) : null}
  </div>
);
