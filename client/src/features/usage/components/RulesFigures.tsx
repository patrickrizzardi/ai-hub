import type { UsagePicker } from '@shared/validation/UsagePicker';
import type { ReactElement, ReactNode } from 'react';

import type { AccountInView } from '../api/useAccountInView';
import {
  compareLabel,
  figureChange,
  formatCount,
  formatMs,
  formatRate,
  formatTokensTenths,
  formatUsageTokens,
} from '../logic/format';
import type { HaikuPurposeWord } from '../logic/haikuPurpose';
import { namingTokensTip, purposeWords } from '../logic/haikuPurpose';
import { capRates, rangeStatement, rulesTips } from '../logic/rules';
import type { UsageAddress } from '../logic/useUsageAddress';
import type { TileModel } from './Tiles';
import { Tiles } from './Tiles';
import { TabToolbar } from './UsageToolbar';

/*
 * What the Rules and picker tab draws the same way for either purpose of Haiku call (the picker or
 * session naming): the line that opens it, the four tiles (the first three are the same figures;
 * the fourth is the picker's picks per call or naming's tokens) and the range and account switches.
 */

/** The line that opens the tab: it covers both accounts, and what its range is. */
export const RulesScope = ({
  data,
  timeZone,
  about,
  children,
}: {
  readonly data: UsagePicker | undefined;
  readonly timeZone: string;
  /** Whose calls these are: the sentence after "Covers both accounts." */
  readonly about: string;
  /** More, after the range. */
  readonly children?: ReactNode;
}): ReactElement => (
  <p className="m-0 border-b border-line px-[18px] py-[9px] text-label leading-[1.4] text-dim max-[700px]:px-3.5">
    <b className="font-medium text-fg">Covers both accounts.</b> {about} Weeks run from Monday
    00:00.
    {data === undefined ? null : ` ${rangeStatement(data.range, timeZone)}`}
    {children}
  </p>
);

/** The fourth tile: the picker's picks per call, or what session naming spends in tokens. */
const fourthTile = (purpose: HaikuPurposeWord, data: UsagePicker, earlier: boolean): TileModel => {
  const { tiles, panel } = data;
  if (purpose === 'naming') {
    const per = panel.tokensPerAnswered;
    return {
      name: 'Tokens',
      value: tiles.tokens.value === null ? '·' : formatUsageTokens(tiles.tokens.value),
      ...(per === null ? {} : { unit: `${formatTokensTenths(per.total)} per answered call` }),
      tip: namingTokensTip,
      change: figureChange(tiles.tokens.value, tiles.tokens.previous, earlier, 'percent'),
    };
  }
  const { picksPerCall, pickedNone } = tiles;
  return {
    name: 'Picks per call',
    value: picksPerCall.value === null ? '·' : picksPerCall.value.toFixed(2),
    ...(pickedNone.value === null ? {} : { unit: `${formatRate(pickedNone.value)} pick none` }),
    tip: rulesTips.picks,
    change: figureChange(picksPerCall.value, picksPerCall.previous, earlier, 'percent'),
  };
};

export const RulesTiles = ({
  purpose,
  data,
  timeZone,
}: {
  readonly purpose: HaikuPurposeWord;
  readonly data: UsagePicker;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = data;
  const earlier = data.range.previous !== null;
  const { average, p95 } = tiles.latencyMs;
  const { timedOut } = tiles;
  const { answeredShare } = tiles.calls;
  return (
    <Tiles
      against={compareLabel(data.range, timeZone)}
      tiles={[
        {
          name: purposeWords[purpose].callsTile,
          value: formatCount(tiles.calls.value),
          ...(answeredShare.value === null
            ? {}
            : { unit: `${Math.round(answeredShare.value * 100)}% answered` }),
          tip: purposeWords[purpose].callsTip,
          change: figureChange(tiles.calls.value, tiles.calls.previous, earlier, 'percent'),
        },
        {
          name: 'Timed out',
          value: timedOut.value === null ? '·' : formatRate(timedOut.value),
          tip: purposeWords[purpose].timedOutTip,
          change:
            timedOut.caps.length > 1
              ? { kind: 'plain', text: capRates(timedOut.caps) }
              : figureChange(timedOut.value, timedOut.previous, earlier, 'points'),
        },
        {
          name: 'Latency',
          value: average.value === null ? '·' : formatMs(average.value),
          ...(p95.value === null ? {} : { unit: `p95 ${formatMs(p95.value)}` }),
          tip: rulesTips.latency,
          change: figureChange(average.value, average.previous, earlier, 'percent'),
        },
        fourthTile(purpose, data, earlier),
      ]}
    />
  );
};

/** The range switch and the account switch, dimmed: these figures belong to the user, not to an account. */
export const RulesToolbar = ({
  address,
  place,
}: {
  readonly address: UsageAddress;
  readonly place: AccountInView;
}): ReactElement => (
  <TabToolbar
    range={address.range}
    onRangeChange={(next) => address.set({ range: next === 'week' ? null : next })}
    accounts={place.accounts}
    accountId={place.scope.accountId}
    onAccountChange={() => undefined}
    accountOff
  />
);
