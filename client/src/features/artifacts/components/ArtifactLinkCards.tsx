import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { useArtifacts } from '../api/queries';
import type { ArtifactRow } from '../api/types';
import { artifactIdsIn } from '../logic/links';
import { nameText } from '../logic/nameLookup';
import { useArtifactNames } from './Atoms';

const cardBase =
  'grid max-w-[420px] grid-cols-[34px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-control bg-surface px-3 py-2.5 text-fg no-underline ring-1 ring-line-strong ring-inset';

const Tile = ({
  icon,
  dim,
}: {
  readonly icon: 'html' | 'markdown' | 'layers' | 'warn';
  readonly dim: boolean;
}): ReactElement => (
  <span
    className={cx(
      'grid size-[34px] place-items-center rounded-control bg-surface-3',
      dim ? 'text-dim' : 'text-acc',
    )}
  >
    <Icon name={icon} size={17} />
  </span>
);

/** An artifact with several versions shows the layers icon; one with a single version, its kind's. */
const tileIcon = (artifact: ArtifactRow): 'html' | 'markdown' | 'layers' => {
  if (artifact.frameCount > 1) {
    return 'layers';
  }
  return artifact.kinds[0] === 'markdown' ? 'markdown' : 'html';
};

/** One artifact link as a card under the message: the artifact's latest version, or "not found". */
const LinkCard = ({ id }: { readonly id: string }): ReactElement => {
  const artifacts = useArtifacts();
  const names = useArtifactNames();
  const artifact = artifacts.data?.find((row) => row.id === id);
  if (artifacts.isPending) {
    return (
      <div role="status" className={cx(cardBase, 'text-dim')}>
        <Tile icon="html" dim />
        <span className="text-ui">Loading artifact…</span>
        <span />
      </div>
    );
  }
  if (artifact === undefined) {
    return (
      <div role="note" className={cx(cardBase, 'text-dim')}>
        <Tile icon="warn" dim />
        <span className="grid gap-0.5">
          <b className="text-row font-medium">Artifact not found</b>
          <small className="text-small">
            No artifact has id <span className="font-mono">{id}</span>. It may never have existed.
          </small>
        </span>
        <span />
      </div>
    );
  }
  const project = names.projectName(artifact.projectId);
  return (
    <a
      href={`/artifacts/${artifact.id}`}
      target="_blank"
      rel="noreferrer noopener"
      title={`Open ${artifact.title}`}
      className={cx(cardBase, 'hover:bg-surface-2 hover:ring-acc-edge')}
    >
      <Tile icon={tileIcon(artifact)} dim={false} />
      <span className="grid min-w-0 gap-0.5">
        <b className="truncate text-row font-medium">{artifact.title}</b>
        <small className="flex flex-wrap gap-x-1.5 text-small text-dim">
          <span>
            {artifact.kinds.map((kind) => (kind === 'html' ? 'HTML' : 'Markdown')).join(' + ')}
          </span>
          <span>·</span>
          <span className="font-mono">
            {artifact.frameCount} {artifact.frameCount === 1 ? 'version' : 'versions'}
          </span>
          <span>·</span>
          <span className="font-mono">v{artifact.latestVersion}</span>
          <span>·</span>
          <span>{project === null ? 'No project' : nameText(project, 'project')}</span>
        </small>
      </span>
      <span className="inline-flex items-center gap-1 text-label whitespace-nowrap text-acc">
        Open
        <Icon name="right" size={14} />
      </span>
    </a>
  );
};

/**
 * A card for each artifact (/artifacts/<id>, or the old /artifacts/boards/<id>) a chat message
 * links to, with or without the hub's origin, under the message that holds the link, which stays as
 * text. A user's message aligns its cards right, as the bubble is; an agent's aligns them left.
 */
export const ArtifactLinkCards = ({
  text,
  align = 'start',
}: {
  readonly text: string;
  readonly align?: 'start' | 'end';
}): ReactElement | null => {
  const ids = artifactIdsIn(text);
  if (ids.length === 0) {
    return null;
  }
  return (
    <div className={cx('mt-2 grid gap-2', align === 'end' ? 'justify-items-end' : 'pl-6')}>
      {ids.map((id) => (
        <LinkCard key={id} id={id} />
      ))}
    </div>
  );
};
