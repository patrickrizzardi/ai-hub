import type { UsageAccount } from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';
import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { cx } from '@/lib/cx';

import type { UsageTabId } from '../logic/tabs';
import { AccountLine } from './UsageHeader';
import { UsageTabs } from './UsageTabs';

/*
 * What every tab of the page sits in (docs/mockups/usage.html, `.main-p` and `.side-p`): the left
 * column, which scrolls, holds the account line, the tab strip and the tab's content; the right
 * column (380px, beside the list; gone at 700px and under) holds the tab's side panel. The frame
 * stays mounted as the tab changes, so the strip keeps its focus while the arrow keys walk it. The tab's
 * view fills the panel and, for a tab with a right-hand column, hands it over with an `AsideSlot`;
 * a tab with none leaves the column out. On a phone a column holding a row's details takes the
 * list's place.
 */

interface AsideState {
  readonly label: string;
  readonly detailOpen: boolean;
}

interface FrameSlot {
  readonly host: HTMLElement | null;
  readonly register: (state: AsideState | null) => void;
}

const SlotContext = createContext<FrameSlot | null>(null);

/**
 * The tab's right-hand column: `children` are drawn in it. `label` names it for screen readers;
 * `detailOpen` says it holds a row's details, which on a phone take the list's place.
 */
export const AsideSlot = ({
  label,
  detailOpen,
  children,
}: {
  readonly label: string;
  readonly detailOpen: boolean;
  readonly children: ReactNode;
}): ReactElement | null => {
  const slot = useContext(SlotContext);
  if (slot === null) {
    throw new Error('AsideSlot sits inside UsageFrame');
  }
  const { register, host } = slot;
  useLayoutEffect(() => {
    register({ label, detailOpen });
    return (): void => {
      register(null);
    };
  }, [label, detailOpen, register]);
  return host === null ? null : createPortal(children, host);
};

export const UsageFrame = ({
  tab,
  onTabChange,
  account,
  timeZone,
  children,
}: {
  readonly tab: UsageTabId;
  readonly onTabChange: (tab: UsageTabId) => void;
  readonly account: UsageAccount | null;
  readonly timeZone: string;
  readonly children: ReactNode;
}): ReactElement => {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [aside, setAside] = useState<AsideState | null>(null);
  const detailOpen = aside?.detailOpen === true;
  return (
    <SlotContext value={{ host, register: setAside }}>
      <div
        className={cx(
          'grid h-full gap-px bg-line-solid max-[700px]:grid-cols-[minmax(0,1fr)]',
          aside === null ? 'grid-cols-[minmax(0,1fr)]' : 'grid-cols-[minmax(0,1fr)_380px]',
        )}
      >
        <div
          className={cx(
            'min-h-0 min-w-0 overflow-auto bg-region',
            detailOpen && 'max-[700px]:hidden',
          )}
        >
          {account === null ? null : <AccountLine account={account} timeZone={timeZone} />}
          <UsageTabs tab={tab} onTabChange={onTabChange}>
            {children}
          </UsageTabs>
        </div>
        <aside
          ref={setHost}
          hidden={aside === null}
          {...(aside === null ? {} : { 'aria-label': aside.label })}
          className={cx('min-h-0 overflow-auto bg-rail', !detailOpen && 'max-[700px]:hidden')}
        />
      </div>
    </SlotContext>
  );
};
