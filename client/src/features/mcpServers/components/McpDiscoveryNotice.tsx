import type { ReactElement, ReactNode } from 'react';

import { Spinner } from '@/components/ui/Spinner';

import { assertNever } from '@/lib/assertNever';

import type { DiscoveryView } from '../logic/useDiscovery';

const box =
  'flex items-start gap-2.5 rounded-control bg-bg px-3 py-2.5 text-ui leading-[1.45] text-prose ring-1 ring-line ring-inset [&_b]:font-medium [&_b]:text-fg';

/** A 16 px slot for the mark, aligned with the first line of text. */
const Mark = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span aria-hidden="true" className="mt-px grid size-4 flex-none place-items-center">
    {children}
  </span>
);

const Host = ({ host }: { readonly host: string }): ReactElement => (
  <b className="font-mono text-label">{host}</b>
);

/**
 * What the hub found of the server's sign-in, in a boxed notice: a green tick when it found one, an
 * amber triangle when it found none (the two addresses are asked for below), and a spinner only
 * while a lookup runs long.
 */
export const McpDiscoveryNotice = ({
  view,
  registers,
}: {
  readonly view: DiscoveryView;
  /** Whether the server lets the hub register itself, so the client ID can stay empty. */
  readonly registers: boolean;
}): ReactElement | null => {
  switch (view.phase) {
    case 'none':
      return null;
    case 'looking':
      return (
        <div role="status" className={box}>
          <Mark>
            <Spinner size={14} label="Looking for the server’s sign-in" />
          </Mark>
          <span>Looking for the server’s sign-in…</span>
        </div>
      );
    case 'found':
      return (
        <div role="status" className={box}>
          <Mark>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              className="text-ok"
              strokeWidth="2.2"
            >
              <path d="M3 8.5l3.2 3L13 4.5" />
            </svg>
          </Mark>
          <span>
            Found the sign-in at <Host host={view.host} />.{' '}
            {registers
              ? 'It registers the hub by itself, so the client ID and secret can stay empty.'
              : 'It does not register the hub by itself, so enter the client ID and secret from the provider’s app.'}
          </span>
        </div>
      );
    case 'notFound':
      return (
        <div role="status" className={box}>
          <Mark>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              className="text-warn"
              strokeWidth="2"
            >
              <path d="M8 2.5l6 11H2z" />
              <path d="M8 7v3M8 11.6v.4" />
            </svg>
          </Mark>
          <span>
            No OAuth details found at <Host host={view.host} />. Enter the provider’s sign-in and
            token URLs below, with a client ID: the hub cannot register itself here.
          </span>
        </div>
      );
    case 'failed':
      return (
        <div role="status" className={box}>
          <Mark>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              className="text-warn"
              strokeWidth="2"
            >
              <path d="M8 2.5l6 11H2z" />
              <path d="M8 7v3M8 11.6v.4" />
            </svg>
          </Mark>
          <span>
            Could not look for a sign-in at <Host host={view.host} /> (
            {view.message.replace(/\.$/, '')}). Enter the provider’s sign-in and token URLs below if
            it has them.
          </span>
        </div>
      );
    default:
      return assertNever(view);
  }
};
