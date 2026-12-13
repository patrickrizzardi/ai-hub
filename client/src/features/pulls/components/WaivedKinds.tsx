import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

export const WaivedKinds = ({
  kinds,
}: {
  readonly kinds: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
}): ReactElement | null =>
  kinds.length === 0 ? null : (
    <section
      aria-label="Waived by Chief"
      className="flex items-start gap-2.5 border-b border-warn-hair bg-warn-wash px-5 py-2.5 text-ui leading-normal max-sm:px-3.5"
    >
      <Icon name="warn" size={15} className="mt-px flex-none text-warn" />
      <div>
        <b className="font-semibold">
          Waived by Chief, not passed and not n/a: no check ran for{' '}
          {kinds.length === 1 ? 'this kind' : 'these kinds'}.
        </b>
        <ul className="m-0 list-none p-0">
          {kinds.map((kind) => (
            <li key={kind.id}>
              <span className="font-mono">{kind.id}</span> waived: {kind.reason}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
