import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactFrame, ArtifactMark } from '../api/types';
import { isGuest, isOutside } from '../logic/marks';
import { GuestTag } from './MarkRowAuthor';
import type { MarkEditing } from '../useMarkEditing';
import { Row } from './MarkRow';

/** One version (an artifact's frame) with the marks drawn on it, for the strip and the Marks tab. */
export interface VersionMarks {
  readonly frame: ArtifactFrame;
  readonly marks: ReadonlyArray<ArtifactMark>;
}

const withHeld = (group: VersionMarks, editing: MarkEditing): ReadonlyArray<ArtifactMark> => {
  const held = [...editing.undoing.values(), ...(editing.editing === null ? [] : [editing.editing])]
    .filter((mark) => mark.frameId === group.frame.id)
    .filter((mark) => !group.marks.some((present) => present.id === mark.id));
  return [...group.marks, ...held].sort((a, b) => a.number - b.number);
};

const MarksLegend = ({
  showSigned,
  showGuest,
}: {
  readonly showSigned: boolean;
  readonly showGuest: boolean;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-b border-line px-3.5 py-2.5 text-small text-dim">
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="size-3 rounded-round bg-mark" />
      Yours
    </span>
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="size-3 rounded-[3px] bg-mark-ext" />
      Outside: people on the link
    </span>
    {showSigned ? (
      <span className="inline-flex items-center gap-1.5">
        <Icon name="shield" size={12} />
        verified email
      </span>
    ) : null}
    {showGuest ? <GuestTag /> : null}
  </div>
);

/** The Marks tab: a group per version that has marks, in tab order, with its Open version. */
export const MarksList = ({
  groups,
  version,
  selected,
  editing,
  onSelectMark,
  onOpenVersion,
}: {
  readonly onSelectMark: (frameId: string, markId: number) => void;
  readonly groups: ReadonlyArray<VersionMarks>;
  readonly editing: MarkEditing;
  /** The artifact's version the frames are shown at; marks from before it are earlier ones. */
  readonly version: number;
  readonly selected: { readonly frameId: string; readonly markId: number } | null;
  readonly onOpenVersion: (frameId: string) => void;
}): ReactElement => {
  const shown = groups.map((group) => ({ ...group, marks: withHeld(group, editing) }));
  const marked = shown.filter((group) => group.marks.length > 0);
  const bare = shown.filter((group) => group.marks.length === 0);
  const everyMark = groups.flatMap((group) => group.marks);
  const hasOutside = everyMark.some(isOutside);
  const hasGuest = everyMark.some(isGuest);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {hasOutside ? (
        <MarksLegend
          showSigned={everyMark.some((mark) => isOutside(mark) && !isGuest(mark))}
          showGuest={hasGuest}
        />
      ) : null}
      {marked.length === 0 ? (
        <div className="grid gap-1.5 px-4 py-6 text-ui text-dim">
          No marks on this artifact yet. Pick a tool above and draw on any version.
        </div>
      ) : null}
      {marked.map((group) => {
        const { frame } = group;
        return (
          <section key={frame.id}>
            <header className="sticky top-0 z-[1] flex items-center gap-2 border-b border-line bg-rail px-3.5 py-2 text-small text-dim">
              <Icon name={frame.kind === 'html' ? 'html' : 'markdown'} size={13} />
              <b className="min-w-0 truncate font-medium text-fg" title={frame.label}>
                {frame.label}
              </b>
              <button
                type="button"
                onClick={() => onOpenVersion(frame.id)}
                className="ml-auto cursor-pointer border-0 bg-transparent p-0 text-small whitespace-nowrap text-acc hover:underline"
              >
                Open version
              </button>
            </header>
            {group.marks.map((mark) => (
              <Row
                key={mark.id}
                mark={mark}
                earlier={mark.version < version}
                selected={selected?.frameId === frame.id && selected.markId === mark.id}
                onSelect={(markId) => onSelectMark(frame.id, markId)}
                editing={editing}
              />
            ))}
          </section>
        );
      })}
      {bare.length === 0 || marked.length === 0 ? null : (
        <p className="m-0 px-3.5 py-3 text-small text-dim">
          No marks on {bare.map((group) => group.frame.label).join(', ')}.
        </p>
      )}
    </div>
  );
};
