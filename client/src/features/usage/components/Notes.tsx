import type { ReactElement, ReactNode } from 'react';
import { useEffect, useState } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

export const Note = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 px-[18px] py-10 text-center text-ui text-dim">{children}</p>
);

export const Loading = ({ label }: { readonly label: string }): ReactElement => (
  <div className="grid place-items-center py-10">
    <span aria-hidden="true">
      <Spinner />
    </span>
    <span className="sr-only">{label}</span>
  </div>
);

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
  const empty = shown === null || shown === undefined || shown === false;
  return (
    <div role={role} className={cx(className, empty && 'sr-only')}>
      {shown}
    </div>
  );
};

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

export const EmptyAnnouncement = ({ text }: { readonly text: string | null }): ReactElement => (
  <LiveRegion role="status" className="sr-only">
    {text}
  </LiveRegion>
);

export const ReadStatus = ({
  loading,
  failure,
}: {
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
