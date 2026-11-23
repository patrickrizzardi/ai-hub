import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { BoardFrame } from '../../api/boardTypes';
import type { ArtifactMark } from '../../api/types';
import { MarkBadge } from '../Atoms';
import { Row } from '../MarksList';

/** One frame with the marks its artifact holds, for the strip and the Marks tab. */
export interface FrameMarks {
  readonly frame: BoardFrame;
  readonly version: number;
  readonly marks: ReadonlyArray<ArtifactMark>;
}

interface PickProps {
  readonly onSelectMark: (artifactId: string, markId: number) => void;
}

/** The strip above the composer: the unsent marks, one pink-outlined group per frame. */
export const BoardUnsentStrip = ({
  groups,
  onSelectMark,
}: PickProps & { readonly groups: ReadonlyArray<FrameMarks> }): ReactElement => {
  const withUnsent = groups
    .map((group) => ({ ...group, marks: group.marks.filter((mark) => mark.sentAt === null) }))
    .filter((group) => group.marks.length > 0);
  const count = withUnsent.reduce((total, group) => total + group.marks.length, 0);
  return (
    <>
      <b className="w-full font-medium">
        {count} {count === 1 ? 'mark' : 'marks'} from {withUnsent.length}{' '}
        {withUnsent.length === 1 ? 'frame' : 'frames'} will be attached
      </b>
      {withUnsent.map((group) => (
        <span
          key={group.frame.artifact.id}
          title={`${group.frame.artifact.title} · v${group.version}`}
          className="inline-flex max-w-full items-center gap-1 rounded-chip py-0.5 pr-1 pl-[7px] text-small text-fg ring-1 ring-mark-edge ring-inset"
        >
          <span className="max-w-[170px] truncate">{group.frame.artifact.title}</span>
          {group.marks.map((mark) => (
            <button
              key={mark.id}
              type="button"
              aria-label={`Show mark ${mark.number} on ${group.frame.artifact.title}`}
              onClick={() => onSelectMark(group.frame.artifact.id, mark.id)}
              className="cursor-pointer rounded-[10px] border-0 bg-transparent p-0"
            >
              <MarkBadge number={mark.number} />
            </button>
          ))}
        </span>
      ))}
    </>
  );
};

/** The Marks tab of a board: a group per frame that has marks, in board order, with its Zoom to frame. */
export const BoardMarksList = ({
  groups,
  selected,
  onSelectMark,
  onZoomToFrame,
}: PickProps & {
  readonly groups: ReadonlyArray<FrameMarks>;
  readonly selected: { readonly artifactId: string; readonly markId: number } | null;
  readonly onZoomToFrame: (artifactId: string) => void;
}): ReactElement => {
  const marked = groups.filter((group) => group.marks.length > 0);
  const bare = groups.filter((group) => group.marks.length === 0);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {marked.length === 0 ? (
        <div className="grid gap-1.5 px-4 py-6 text-ui text-dim">
          No marks on this board yet. Pick a tool above and draw on any frame.
        </div>
      ) : null}
      {marked.map((group) => {
        const { artifact } = group.frame;
        return (
          <section key={artifact.id}>
            <header className="sticky top-0 z-[1] flex items-center gap-2 border-b border-line bg-rail px-3.5 py-2 text-small text-dim">
              <Icon name={artifact.kind === 'html' ? 'html' : 'markdown'} size={13} />
              <b className="min-w-0 truncate font-medium text-fg" title={artifact.title}>
                {artifact.title}
              </b>
              <span className="font-mono">v{group.version}</span>
              <button
                type="button"
                onClick={() => onZoomToFrame(artifact.id)}
                className="ml-auto cursor-pointer border-0 bg-transparent p-0 text-small whitespace-nowrap text-acc hover:underline"
              >
                Zoom to frame
              </button>
            </header>
            {group.marks.map((mark) => (
              <Row
                key={mark.id}
                mark={mark}
                earlier={mark.version < group.version}
                selected={selected?.artifactId === artifact.id && selected.markId === mark.id}
                onSelect={(markId) => onSelectMark(artifact.id, markId)}
              />
            ))}
          </section>
        );
      })}
      {bare.length === 0 || marked.length === 0 ? null : (
        <p className="m-0 px-3.5 py-3 text-small text-dim">
          No marks on {bare.map((group) => group.frame.artifact.title).join(', ')}.
        </p>
      )}
    </div>
  );
};
