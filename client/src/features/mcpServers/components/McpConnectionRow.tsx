import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { assertNever } from '@/lib/assertNever';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';

import type { Connection } from '../logic/connectionState';
import { dayAtWords, failureWords, whenWords } from '../logic/connectionState';

const well =
  'flex flex-wrap items-center gap-2.5 rounded-control bg-bg px-3 py-2 ring-1 ring-line ring-inset';
const actionButton = 'max-sm:min-h-11 max-sm:flex-1';

const Mark = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span aria-hidden="true" className="mt-px grid size-4 flex-none place-items-center self-start">
    {children}
  </span>
);

const WarnMark = (): ReactElement => (
  <Mark>
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className="text-warn"
    >
      <path d="M8 2.5l6 11H2z" />
      <path d="M8 7v3M8 11.6v.4" />
    </svg>
  </Mark>
);

const CrossMark = (): ReactElement => (
  <Mark>
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      className="text-crit"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  </Mark>
);

/** The text of a row: one line of state and the detail under it. */
const Words = ({
  lead,
  detail,
  mono = false,
}: {
  readonly lead: ReactNode;
  readonly detail?: ReactNode;
  readonly mono?: boolean;
}): ReactElement => (
  <span className="min-w-0 flex-[1_1_220px] text-ui leading-[1.35] text-prose">
    {lead}
    {detail === undefined ? null : (
      <small
        className={
          mono
            ? 'mt-[3px] block font-mono text-small [overflow-wrap:anywhere] text-prose'
            : 'mt-[3px] block text-small text-dim'
        }
      >
        {detail}
      </small>
    )}
  </span>
);

const Actions = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="flex flex-wrap gap-1.5 max-sm:w-full">{children}</span>
);

/**
 * The sign-in's state in one well, the shape of the sealed key row: a mark, one line of state, the
 * detail under it and the row's actions. Words and a mark carry every state, never colour alone.
 */
export const McpConnectionRow = ({
  connection,
  host,
  now,
  onReconnect,
  onDisconnect,
  onKeepSignIn,
  onOpenAgain,
  onStopWaiting,
}: {
  readonly connection: Connection;
  /** The server's host, named in "Waiting for you to sign in at …". */
  readonly host: string;
  readonly now: number;
  /** Connect again: saves the draft and opens the provider's sign-in. */
  readonly onReconnect: () => void;
  readonly onDisconnect: () => void;
  readonly onKeepSignIn: () => void;
  readonly onOpenAgain: () => void;
  readonly onStopWaiting: () => void;
}): ReactElement => (
  <Field label="Connection" group>
    {() => (
      <Row
        {...{
          connection,
          host,
          now,
          onReconnect,
          onDisconnect,
          onKeepSignIn,
          onOpenAgain,
          onStopWaiting,
        }}
      />
    )}
  </Field>
);

const Row = ({
  connection,
  host,
  now,
  onReconnect,
  onDisconnect,
  onKeepSignIn,
  onOpenAgain,
  onStopWaiting,
}: Parameters<typeof McpConnectionRow>[0]): ReactElement => {
  switch (connection.kind) {
    case 'notConnected':
      return (
        <div role="status" className={well}>
          <StatusDot status="idle" label="Not connected" size="md" pulse={false} />
          <Words
            lead="Not connected"
            detail="Save and connect opens the provider’s sign-in in a new tab."
          />
        </div>
      );
    case 'connecting':
      return (
        <div role="status" className={well}>
          <Spinner size={14} label="Waiting" />
          <Words
            lead={
              <>
                Waiting for you to sign in at <span className="font-mono text-small">{host}</span>
              </>
            }
            detail="The sign-in opened in a new tab. This updates by itself when you finish there."
          />
          <Actions>
            <Button variant="secondary" size="sm" className={actionButton} onClick={onOpenAgain}>
              Open sign-in again
            </Button>
            <Button variant="ghost" size="sm" className={actionButton} onClick={onStopWaiting}>
              Stop waiting
            </Button>
          </Actions>
        </div>
      );
    case 'connected':
      return (
        <div role="status" className={well}>
          <StatusDot status="ok" label="Connected" size="md" pulse={false} />
          <Words
            lead={
              connection.expiresAt === null
                ? 'Connected'
                : `Connected · access token valid until ${whenWords(connection.expiresAt, now)}`
            }
            detail={
              connection.signedInAt === null
                ? 'The hub renews the token by itself.'
                : `Signed in ${dayAtWords(connection.signedInAt)}. The hub renews the token by itself.`
            }
          />
          <Actions>
            <Button variant="secondary" size="sm" className={actionButton} onClick={onReconnect}>
              Reconnect
            </Button>
            <Button variant="ghost" size="sm" className={actionButton} onClick={onDisconnect}>
              Disconnect
            </Button>
          </Actions>
        </div>
      );
    case 'disconnecting':
      return (
        <div role="status" className={well}>
          <StatusDot status="idle" label="Disconnected when you save" size="md" pulse={false} />
          <Words lead="The sign-in is removed when you save. Agents then get no tools from this server." />
          <Actions>
            <Button variant="ghost" size="sm" className={actionButton} onClick={onKeepSignIn}>
              Keep the sign-in
            </Button>
          </Actions>
        </div>
      );
    case 'expired':
      return (
        <div role="status" className={well}>
          <WarnMark />
          <Words
            lead={`Sign-in expired ${whenWords(connection.expiredAt, now)}`}
            detail="The provider refused to renew it, so agents get no tools from this server until you connect again."
          />
        </div>
      );
    case 'failed': {
      const words = failureWords(connection.reason, connection.detail, host);
      return (
        <div role="status" className={well}>
          <CrossMark />
          <Words lead={words.lead} detail={words.quote ?? undefined} mono />
        </div>
      );
    }
    default:
      return assertNever(connection);
  }
};
