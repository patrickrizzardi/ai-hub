import type { ReactElement, ReactNode } from 'react';
import { useEffect, useState } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

/** A line standing where a list or panel would be: why it is empty, or why it could not be read. */
export const Note = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 px-[18px] py-10 text-center text-ui text-dim">{children}</p>
);

/** The spinner standing where a list or panel will be; `label` is for screen readers only. */
export const Loading = ({ label }: { readonly label: string }): ReactElement => (
  <div className="grid place-items-center py-10">
    <span aria-hidden="true">
      <Spinner />
    </span>
    <span className="sr-only">{label}</span>
  </div>
);

/**
 * A live region that is in the page before its message arrives, so a screen reader announces the
 * message (a region that appears with its text already inside is often passed over). `status` is
 * polite, for a list that is loading or empty; `alert` interrupts, for a failure and the control
 * that retries it.
 */
export const LiveRegion = ({
  role,
  className,
  children,
}: {
  readonly role: 'status' | 'alert';
  readonly className?: string;
  readonly children?: ReactNode;
}): ReactElement => {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    setArmed(true);
  }, []);
  const shown = armed ? children : null;
  // Empty, the region is kept for the screen reader but takes no room (and no gap in a grid).
  const empty = shown === null || shown === undefined || shown === false;
  return (
    <div role={role} className={cx(className, empty && 'sr-only')}>
      {shown}
    </div>
  );
};

/** The line shown while an open row or card reads its detail; `name` is for screen readers only. */
export const LoadingLine = ({ name }: { readonly name: string }): ReactElement => (
  <>
    <span aria-hidden="true">
      <Spinner size={14} />
    </span>
    <span>
      Loading<span className="sr-only"> {name}</span>…
    </span>
  </>
);

/** What a list says when it has no rows, read out when it appears; the visible line stays as drawn. */
export const EmptyAnnouncement = ({ text }: { readonly text: string | null }): ReactElement => (
  <LiveRegion role="status" className="sr-only">
    {text}
  </LiveRegion>
);

/**
 * What stands where a tab's figures will be while they read and when they could not be read, each
 * in a live region that is in the page before its message: "Loading quality" is announced politely,
 * a failure interrupts. A failure shows alone (never beside a spinner).
 */
export const ReadStatus = ({
  loading,
  failure,
}: {
  /** Names what is loading ("Loading quality"); null when nothing is. */
  readonly loading: string | null;
  readonly failure: string | null;
}): ReactElement => (
  <>
    <LiveRegion role="status">
      {failure === null && loading !== null ? <Loading label={loading} /> : null}
    </LiveRegion>
    <LiveRegion role="alert">{failure === null ? null : <Note>{failure}</Note>}</LiveRegion>
  </>
);
