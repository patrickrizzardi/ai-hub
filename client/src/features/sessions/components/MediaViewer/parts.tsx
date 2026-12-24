import type { ReactElement, RefObject } from 'react';

import type { SessionImage } from '@shared/validation/SessionImage';

import { Icon } from '@/components/ui/Icon';
import type { IconName } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ViewerAction, ViewerState } from '../../logic/viewer';
import { imageSenderName } from '../../logic/viewer';

const clockWords = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

export const clockOf = (iso: string): string => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : clockWords.format(ms);
};

export const fileName = (name: string): string => name.split('/').pop() ?? name;

export const Ring = ({ small = false }: { readonly small?: boolean }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'grid flex-none place-items-center rounded-round border-[1.5px] border-acc',
      small ? 'size-[13px]' : 'size-4',
    )}
  >
    <span className={cx('rounded-round bg-acc', small ? 'size-1' : 'size-[5px]')} />
  </span>
);

export const Who = ({
  image,
  agentName,
}: {
  readonly image: SessionImage;
  readonly agentName: string;
}): ReactElement =>
  image.source === 'user' ? (
    <span className="rounded-chip bg-acc-tint px-1.5 py-[3px] text-micro leading-none font-medium text-fg ring-1 ring-acc-hair ring-inset">
      You
    </span>
  ) : (
    <span className="flex items-center gap-2 text-small leading-none font-semibold whitespace-nowrap text-fg">
      <Ring />
      {imageSenderName(image, agentName)}
    </span>
  );

export const BarButton = ({
  icon,
  label,
  title,
  onClick,
  className,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly title?: string;
  readonly onClick: () => void;
  readonly className?: string;
}): ReactElement => (
  <button
    type="button"
    aria-label={label}
    title={title ?? label}
    onClick={onClick}
    className={cx(
      'grid size-[30px] flex-none place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
      className,
    )}
  >
    <Icon name={icon} size={16} />
  </button>
);

export interface ViewProps {
  readonly state: ViewerState;
  readonly images: ReadonlyArray<SessionImage>;
  readonly agentName: string;
  readonly act: (action: ViewerAction) => void;
  readonly onJump: (image: SessionImage) => void;
  readonly idle: boolean;
  readonly closeRef: RefObject<HTMLButtonElement | null>;
}
