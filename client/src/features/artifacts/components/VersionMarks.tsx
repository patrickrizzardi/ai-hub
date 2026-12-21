import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactFrame, ArtifactMark } from '../api/types';
import { isOutside } from '../logic/marks';
import { letterOf } from '../logic/versions';
import { MarkBadge } from './Atoms';
import { Row } from './MarkRow';

/** One version (an artifact's frame) with the marks drawn on it, for the strip and the Marks tab. */
export interface VersionMarks {
  readonly frame: ArtifactFrame;
  readonly marks: ReadonlyArray<ArtifactMark>;
}

interface PickProps {
  readonly onSelectMark: (frameId: string, markId: number) => void;
}

/** What a version is called in the strip: its letter when its label has one, else the label. */
const shortName = (frame: ArtifactFrame, name: string): string =>
  letterOf(name).letter ?? frame.label;

/**
 * The strip above the composer: the unsent marks, one pink-outlined group per version, so the agent
 * gets them grouped as the owner sees them.
 */
export const UnsentStrip = ({
  groups,
  names,
  version,
  onSelectMark,
}: PickProps & {
  readonly groups: ReadonlyArray<VersionMarks>;
  /** Each frame's label as the version row shows it, by frame id. */
  readonly names: Readonly<Record<string, string>>;
  /** The artifact's version the frames are shown at. */
  readonly version: number;
}): ReactElement => {
  const withUnsent = groups
    .map((group) => ({ ...group, marks: group.marks.filter((mark) => mark.sentAt === null) }))
    .filter((group) => group.marks.length > 0);
  const lanes = withUnsent.flatMap((group) =>
    [group.marks.filter((mark) => !isOutside(mark)), group.marks.filter(isOutside)]
      .filter((marks) => marks.length > 0)
      .map((marks) => ({ frame: group.frame, marks })),
  );
  const count = withUnsent.reduce((total, group) => total + group.marks.length, 0);
  const outside = withUnsent.reduce(
    (total, group) => total + group.marks.filter(isOutside).length,
    0,
  );
  return (
    <>
      <b className="font-medium">
        {count} {count === 1 ? 'mark' : 'marks'} will be attached
      </b>
      {lanes.map((group) => {
        const name = shortName(group.frame, names[group.frame.id] ?? group.frame.label);
        return (
          <span
            key={`${group.frame.id}-${group.marks.every(isOutside) ? 'outside' : 'owner'}`}
            title={group.frame.label}
            className={cx(
              'inline-flex max-w-full items-center gap-1 rounded-chip py-0.5 pr-1 pl-[7px] text-small text-fg ring-1 ring-inset',
              group.marks.every(isOutside) ? 'ring-mark-ext-edge' : 'ring-mark-edge',
            )}
          >
            <span className="max-w-[170px] truncate font-mono font-semibold">{name}</span>
            {group.marks.map((mark) => (
              <button
                key={mark.id}
                type="button"
                aria-label={`Show mark ${mark.number} on ${group.frame.label}`}
                onClick={() => onSelectMark(group.frame.id, mark.id)}
                className="cursor-pointer rounded-[10px] border-0 bg-transparent p-0"
              >
                <MarkBadge number={mark.number} outside={isOutside(mark)} />
              </button>
            ))}
          </span>
        );
      })}
      {outside === 0 ? null : (
        <span className="inline-flex items-center gap-1 text-small text-mark-ext">
          <Icon name="userPlus" size={12} />
          {outside} outside
        </span>
      )}
      {withUnsent.some((group) => group.marks.some((mark) => mark.version < version)) ? (
        <span className="ml-auto text-small text-dim">
          earliest made on v
          {Math.min(...withUnsent.flatMap((group) => group.marks.map((mark) => mark.version)))}
        </span>
      ) : null}
    </>
  );
};

const MarksLegend = (): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-b border-line px-3.5 py-2.5 text-small text-dim">
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="size-3 rounded-round bg-mark" />
      Yours
    </span>
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="size-3 rounded-[3px] bg-mark-ext" />
      Outside: people you shared the link with
    </span>
  </div>
);

/** The Marks tab: a group per version that has marks, in tab order, with its Open version. */
export const MarksList = ({
  groups,
  version,
  selected,
  onSelectMark,
  onOpenVersion,
}: PickProps & {
  readonly groups: ReadonlyArray<VersionMarks>;
  /** The artifact's version the frames are shown at; marks from before it are earlier ones. */
  readonly version: number;
  readonly selected: { readonly frameId: string; readonly markId: number } | null;
  readonly onOpenVersion: (frameId: string) => void;
}): ReactElement => {
  const marked = groups.filter((group) => group.marks.length > 0);
  const bare = groups.filter((group) => group.marks.length === 0);
  const hasOutside = groups.some((group) => group.marks.some(isOutside));
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {hasOutside ? <MarksLegend /> : null}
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
