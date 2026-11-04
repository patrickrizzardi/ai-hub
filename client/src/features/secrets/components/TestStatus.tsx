import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import type { DotStatus } from '@/components/ui/StatusDot';
import { StatusDot } from '@/components/ui/StatusDot';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { formatAgo } from '@/lib/duration';
import type { SecretView } from '@shared/validation/Secret';

/** Who a token's Test asks: Claude for an account's token, GitHub for the git token. */
export type TestedBy = 'Claude' | 'GitHub';

interface TestStatusProps {
  /** The token's view; its testResult and testedAt are the last Test. */
  readonly token: SecretView;
  readonly by: TestedBy;
  /** A Test is on its way. */
  readonly testing: boolean;
  /** Why the last Test could not run at all (the hub refused it, or the connection dropped). */
  readonly failure: string | null;
}

/**
 * What the last Test said, in place beside its button: accepted (green), refused (red),
 * unreachable (amber), a Test on its way, or none since the token was saved.
 */
export const TestStatus = ({ token, by, testing, failure }: TestStatusProps): ReactElement => {
  const now = useNow();
  if (testing) {
    return (
      <span role="status" className="flex items-center gap-2 text-label leading-none text-dim">
        <Spinner size={12} label="Testing" />
        Asking {by} whether the token works
      </span>
    );
  }
  if (failure !== null) {
    return (
      <span role="status" className="text-label leading-[1.35] text-crit">
        {failure}
      </span>
    );
  }
  if (token.testResult === null || token.testedAt === null) {
    return (
      <span role="status" className="text-small leading-none text-dim">
        {token.createdAt === token.updatedAt ? 'Not tested yet' : 'Not tested since it was saved'}
      </span>
    );
  }
  const ago = formatAgo(now - Date.parse(token.testedAt));
  const results: Record<
    NonNullable<SecretView['testResult']>,
    { dot: DotStatus; tone: string; text: string }
  > = {
    accepted: { dot: 'ok', tone: 'text-ok', text: `Accepted by ${by} · ${ago}` },
    refused: { dot: 'crit', tone: 'text-crit', text: `Refused: ${by} did not accept the token` },
    unreachable: { dot: 'warn', tone: 'text-warn', text: `Could not reach ${by} · ${ago}` },
  };
  const shown = results[token.testResult];
  return (
    <span
      role="status"
      className={cx('flex items-center gap-2 text-label leading-[1.35]', shown.tone)}
    >
      <StatusDot status={shown.dot} label={token.testResult} pulse={false} />
      {shown.text}
    </span>
  );
};
