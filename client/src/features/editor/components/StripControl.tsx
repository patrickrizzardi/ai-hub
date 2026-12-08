import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import type { EditorRoot } from '@shared/validation/Editor';

import type { RestartKind } from '../logic/restart';
import { busyWords } from '../logic/restart';
import type { WorktreeRow } from '../logic/worktrees';

/*
 * The control at a strip's end (ui-standards "Editor"). At 1080 it is one 24×24 icon control: a
 * closed grey padlock (locked), an open amber padlock on the warn wash with a warn-edge ring
 * (unlocked by you), ▾ on yours; an unattached strip says "not in VS Code" beside Attach…. At 2560
 * a state chip (read-only, editable, not in VS Code) sits beside one labelled button. While the
 * strip's worktree is being unlocked, locked or attached, a spinner and its words replace both.
 */

/** What a strip's worktree is to VS Code: it has no root yet, or the root's access and attach. */
export type StripAccess = 'yours' | 'locked' | 'unlocked' | 'unattached' | 'unknown';

/** The strip's access state from the editor's roots; `unknown` until the editor has told them. */
export const stripAccess = (row: WorktreeRow, root: EditorRoot | undefined): StripAccess => {
  if (row.mine) {
    return 'yours';
  }
  if (root === undefined) {
    return 'unknown';
  }
  if (!root.attached) {
    return 'unattached';
  }
  return root.access === 'rw' ? 'unlocked' : 'locked';
};

const iconControl =
  'inline-grid size-6 flex-none cursor-pointer place-items-center rounded-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc';

/** The words and spinner shown while the strip's worktree waits for VS Code to restart. */
export const BusyWords = ({ kind }: { readonly kind: RestartKind }): ReactElement => (
  <span role="status" className="inline-flex flex-none items-center gap-1.5 text-small text-prose">
    <Spinner size={12} label={busyWords[kind]} />
    {busyWords[kind]}
  </span>
);

interface StripControlProps {
  readonly row: WorktreeRow;
  readonly access: StripAccess;
  /** The 2560 layout: a chip and a labelled button, else the 24×24 icon control. */
  readonly tall: boolean;
  readonly expanded: boolean;
  readonly onPress: () => void;
}

const who = (row: WorktreeRow): string => (row.who === null ? 'this agent' : `${row.who}’s`);

/**
 * The button of a strip's control: one press opens the strip's own popover (the Unlock or Lock
 * confirm, the Attach card, or Your worktrees). `aria-expanded` follows that popover.
 */
export const StripControl = ({
  row,
  access,
  tall,
  expanded,
  onPress,
}: StripControlProps): ReactElement | null => {
  if (access === 'unknown') {
    return null;
  }
  if (access === 'unattached') {
    return (
      <>
        {tall ? (
          <Chip tone="muted">not in VS Code</Chip>
        ) : (
          <span className="flex-none text-meta text-placeholder">not in VS Code</span>
        )}
        <Button
          variant="secondary"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={expanded}
          aria-label={`Attach ${who(row)} worktree`}
          onClick={onPress}
          className="flex-none px-2 py-1 text-small"
        >
          Attach…
        </Button>
      </>
    );
  }
  if (access === 'yours') {
    return tall ? (
      <>
        <Chip tone="ok">editable</Chip>
        <Button
          variant="secondary"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={expanded}
          onClick={onPress}
          className="flex-none px-2 py-1 text-small"
        >
          Worktrees ▾
        </Button>
      </>
    ) : (
      <button
        type="button"
        aria-label="Your worktrees"
        aria-haspopup="dialog"
        aria-expanded={expanded}
        onClick={onPress}
        className={cx(iconControl, 'text-[11px] text-dim hover:bg-hover hover:text-fg')}
      >
        <span aria-hidden="true">▾</span>
      </button>
    );
  }
  const unlocked = access === 'unlocked';
  const label = `${unlocked ? 'Lock' : 'Unlock'} ${who(row)} worktree`;
  if (tall) {
    return (
      <>
        <Chip tone={unlocked ? 'warn' : 'muted'}>{unlocked ? 'editable' : 'read-only'}</Chip>
        <Button
          variant="secondary"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={expanded}
          onClick={onPress}
          className="flex-none gap-1.5 px-2 py-1 text-small"
        >
          <Icon name={unlocked ? 'unlock' : 'lock'} size={13} />
          {unlocked ? 'Lock…' : 'Unlock…'}
        </Button>
      </>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      onClick={onPress}
      className={cx(
        iconControl,
        unlocked
          ? 'bg-warn-wash text-warn ring-1 ring-warn-edge ring-inset'
          : 'text-dim hover:bg-hover hover:text-fg',
      )}
    >
      <Icon name={unlocked ? 'unlock' : 'lock'} size={14} />
    </button>
  );
};

// the frames' chip: a 1px edge on every tone; amber for an agent's root unlocked by you, green for yours
const chipTones = {
  ok: 'border-ok-edge bg-ok-soft text-ok',
  warn: 'border-warn-edge bg-warn-wash text-warn',
  muted: 'border-line-strong text-placeholder',
} as const;

/** The state chip beside a tall strip's button. */
const Chip = ({
  tone,
  children,
}: {
  readonly tone: 'ok' | 'warn' | 'muted';
  readonly children: string;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex flex-none items-center rounded-chip px-1.5 py-[3px] text-micro leading-none font-medium whitespace-nowrap',
      'border',
      chipTones[tone],
    )}
  >
    {children}
  </span>
);
