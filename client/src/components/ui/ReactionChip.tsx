import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

type ReactionChipState = 'delivered' | 'queued' | 'failed';

interface ReactionChipProps {
  readonly emoji: string;
  readonly state: ReactionChipState;
  readonly tip: string;
  readonly name: string;
  readonly onRemove?: (() => void) | undefined;
}

const chipLook =
  'inline-flex h-[26px] min-w-8 items-center justify-center gap-[5px] rounded-chip px-[7px] text-small leading-none text-fg animate-chip-in @max-[620px]/pane:h-8 @max-[620px]/pane:min-w-10';

const stateLook: Record<ReactionChipState, string> = {
  delivered: 'bg-acc-tint ring-1 ring-acc-hair ring-inset',
  queued: 'bg-transparent outline-1 -outline-offset-1 outline-acc-dash outline-dashed',
  failed: 'bg-warn-soft ring-1 ring-warn-edge ring-inset',
};

const hoverLook: Record<ReactionChipState, string> = {
  delivered: 'hover:bg-acc-soft hover:ring-acc-dash',
  queued: 'hover:bg-acc-wash',
  failed: 'hover:bg-warn-wash',
};

export const ReactionChip = ({
  emoji,
  state,
  tip,
  name,
  onRemove,
}: ReactionChipProps): ReactElement => {
  const content = (
    <>
      <span className="text-emoji">{emoji}</span>
      {state === 'queued' ? <span className="font-mono text-micro text-dim">queued</span> : null}
      {state === 'failed' ? (
        <span className="flex items-center gap-1 text-small text-warn">
          <Icon name="warn" size={12} />
          not delivered
        </span>
      ) : null}
    </>
  );
  if (onRemove === undefined) {
    return (
      <Tooltip content={tip}>
        <span tabIndex={0} role="img" aria-label={name} className={cx(chipLook, stateLook[state])}>
          {content}
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={tip}>
      <button
        type="button"
        aria-label={name}
        onClick={onRemove}
        className={cx(chipLook, stateLook[state], hoverLook[state], 'cursor-pointer')}
      >
        {content}
      </button>
    </Tooltip>
  );
};

interface ReactButtonProps extends Omit<ComponentProps<'button'>, 'disabled'> {
  readonly disabledReason?: string | undefined;
}

export const ReactButton = ({
  disabledReason,
  className,
  onClick,
  ...rest
}: ReactButtonProps): ReactElement => {
  const disabled = disabledReason !== undefined;
  const button = (
    <button
      type="button"
      aria-haspopup="dialog"
      {...rest}
      {...(disabled ? { 'aria-disabled': true } : { onClick })}
      className={cx(
        'inline-flex min-h-6 items-center gap-1.5 rounded-control border-0 bg-transparent px-1.5 text-small leading-none text-dim transition-colors @max-[620px]/pane:min-h-11',
        disabled
          ? 'cursor-not-allowed opacity-40'
          : 'cursor-pointer hover:bg-hover hover:text-fg aria-expanded:bg-hover aria-expanded:text-fg',
        className,
      )}
    >
      <Icon name="react" size={14} />
      React
    </button>
  );
  return disabled ? <Tooltip content={disabledReason}>{button}</Tooltip> : button;
};
