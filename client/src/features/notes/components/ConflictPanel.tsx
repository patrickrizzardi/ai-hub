import type { ReactElement } from 'react';
import { useId } from 'react';

import { Banner } from '@/components/ui/Banner';
import { cx } from '@/lib/cx';

import type { Note } from '../api/types';
import type { ConflictField, Side } from '../logic/conflict';
import { conflictLabels, markChanges, readConflict } from '../logic/conflict';
import type { NoteDraft } from '../logic/draft';
import { readWhenLine } from '../logic/draft';
import type { Names } from '../logic/names';

/*
 * The version conflict (docs/mockups/notes.html, "edit-conflict"): what changed since the owner
 * opened the note, with Yours and Theirs side by side for each field both sides changed. Yours is
 * picked by default. The hub does not say who wrote the other version, so the banner gives its
 * time and versions.
 */

/** What one field of a draft reads as, for the two panes. */
const valueOf = (draft: NoteDraft, field: ConflictField, names: Names): string => {
  switch (field) {
    case 'title':
      return draft.title;
    case 'readWhen':
      return readWhenLine(draft);
    case 'body':
      return draft.body;
    case 'trigger':
      return draft.trigger === 'ALWAYS' ? 'Always' : 'Relevance';
    case 'sharing':
      return names.sharing({ share: draft.share, roleIds: draft.roleIds });
    case 'where':
      return names.where(draft.projectIds);
    case 'expires':
    default:
      return draft.expiresOn === '' ? 'Never' : draft.expiresOn;
  }
};

export interface ConflictState {
  /** The draft the owner was saving. */
  readonly yours: NoteDraft;
  /** The note as the owner had opened it, and as the hub holds it now. */
  readonly base: NoteDraft;
  readonly theirs: NoteDraft;
  readonly baseVersion: number;
  readonly current: Note;
  readonly picks: Partial<Record<ConflictField, Side>>;
}

const Marked = ({
  text,
  other,
}: {
  readonly text: string;
  readonly other: string;
}): ReactElement => (
  <>
    {markChanges(text, other).map((mark, at) =>
      mark.changed ? (
        <ins key={at} className="bg-ok-mark text-fg no-underline">
          {mark.text}
        </ins>
      ) : (
        <span key={at}>{mark.text}</span>
      ),
    )}
  </>
);

const Choice = ({
  name,
  side,
  checked,
  who,
  onPick,
  children,
  code,
}: {
  readonly name: string;
  readonly side: Side;
  readonly checked: boolean;
  readonly who: string;
  readonly onPick: (side: Side) => void;
  readonly children: ReactElement;
  readonly code: boolean;
}): ReactElement => {
  const valueId = useId();
  return (
    <label
      className={cx(
        'grid cursor-pointer grid-cols-[18px_minmax(0,1fr)] content-start gap-x-2 gap-y-1 px-2.5 py-[9px] text-ui text-prose has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-acc has-[:focus-visible]:ring-inset',
        checked && 'bg-acc-soft',
        side === 'theirs' && 'border-l border-line max-[640px]:border-t max-[640px]:border-l-0',
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={() => onPick(side)}
        aria-label={who}
        aria-describedby={valueId}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className="mt-px grid size-[15px] place-items-center rounded-round border-[1.5px] border-dim peer-checked:border-acc peer-checked:after:size-[7px] peer-checked:after:rounded-round peer-checked:after:bg-acc peer-checked:after:content-['']"
      />
      <span className="col-start-2 text-small text-dim">{who}</span>
      <span
        id={valueId}
        className={cx(
          'col-start-2 [overflow-wrap:anywhere] whitespace-pre-wrap',
          code && 'font-mono text-small leading-[1.5]',
        )}
      >
        {children}
      </span>
    </label>
  );
};

export const ConflictPanel = ({
  state,
  onPick,
  names,
  timeText,
}: {
  readonly state: ConflictState;
  readonly onPick: (field: ConflictField, side: Side) => void;
  readonly names: Names;
  /** The time the other version was written, already formatted. */
  readonly timeText: string;
}): ReactElement => {
  const groupId = useId();
  const reading = readConflict(state.base, state.yours, state.theirs);
  const kept = [...reading.theirsOnly, ...reading.yoursOnly];
  return (
    <div className="grid gap-2.5">
      <Banner tone="warn" role="alert">
        <b>This note changed since you opened it.</b> It was updated at {timeText} (version{' '}
        {state.baseVersion} → {state.current.version}). Nothing you typed is lost: pick what to keep
        below, then save as version {state.current.version + 1}.
      </Banner>
      {reading.clashing.length === 0 ? null : (
        <div className="grid gap-2.5">
          <span className="text-small font-semibold tracking-[0.04em] text-dim uppercase">
            Resolve <span className="font-mono">{reading.clashing.length}</span>{' '}
            {reading.clashing.length === 1 ? 'field' : 'fields'}
          </span>
          {reading.clashing.map((field) => {
            const yours = valueOf(state.yours, field, names);
            const theirs = valueOf(state.theirs, field, names);
            const picked = state.picks[field] ?? 'yours';
            const code = field === 'body';
            return (
              <div
                key={field}
                role="radiogroup"
                aria-label={conflictLabels[field]}
                className="overflow-hidden rounded-control ring-1 ring-line-strong ring-inset"
              >
                <div className="flex items-center gap-2 border-b border-line bg-surface px-2.5 py-[7px] text-ui">
                  <b className="font-medium">{conflictLabels[field]}</b>
                  <span className="ml-auto text-small text-dim">you both changed it</span>
                </div>
                <div className="grid grid-cols-2 max-[640px]:grid-cols-1">
                  <Choice
                    name={`${groupId}-${field}`}
                    side="yours"
                    checked={picked === 'yours'}
                    who="Yours"
                    onPick={(side) => onPick(field, side)}
                    code={code}
                  >
                    <Marked text={yours} other={theirs} />
                  </Choice>
                  <Choice
                    name={`${groupId}-${field}`}
                    side="theirs"
                    checked={picked === 'theirs'}
                    who={`Theirs, ${timeText}`}
                    onPick={(side) => onPick(field, side)}
                    code={code}
                  >
                    <Marked text={theirs} other={yours} />
                  </Choice>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {kept.length === 0 ? null : (
        <div className="grid gap-1 rounded-control px-2.5 py-2 text-ui text-dim ring-1 ring-line-strong ring-inset">
          {reading.theirsOnly.length === 0 ? null : (
            <span>
              <b className="font-medium text-prose">
                {reading.theirsOnly.map((field) => conflictLabels[field]).join(', ')}
              </b>
              : only the other version changed it, so it is kept as it is now.
            </span>
          )}
          {reading.yoursOnly.length === 0 ? null : (
            <span>
              <b className="font-medium text-prose">
                {reading.yoursOnly.map((field) => conflictLabels[field]).join(', ')}
              </b>
              : only you changed it, so your change stays.
            </span>
          )}
        </div>
      )}
      <p className="m-0 text-small leading-[1.45] text-dim">
        The fields below show the result. Edit them further if neither side is right; picking an
        option above replaces that field.
      </p>
    </div>
  );
};
