import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

export const PhoneBackBar = ({
  title,
  onBack,
}: {
  readonly title: string;
  readonly onBack: () => void;
}): ReactElement => (
  <header className="flex h-[52px] flex-none items-center gap-1 border-b border-line-solid bg-rail px-1">
    <button
      type="button"
      aria-label="Back to sessions"
      onClick={onBack}
      className="grid size-11 flex-none cursor-pointer place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-hover hover:text-fg"
    >
      <Icon name="left" size={20} />
    </button>
    <h2 className="m-0 min-w-0 flex-1 truncate px-1 text-[length:clamp(15px,14.2px+0.3cqi,16px)] font-semibold">
      {title}
    </h2>
  </header>
);
