import type { ReactElement } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { formatCount } from '../logic/format';
import type { HaikuPurposeWord } from '../logic/haikuPurpose';
import { haikuPurposeWords, purposeWords } from '../logic/haikuPurpose';

/*
 * The "Haiku calls for" switch at the top of the Rules and picker tab: which purpose of Haiku call
 * the tab shows, each with its calls in the range ("·" while that is read or could not be). On a
 * phone it fills the row, its segments 44px tall.
 */
export const HaikuPurposeSwitch = ({
  purpose,
  onPurposeChange,
  counts,
}: {
  readonly purpose: HaikuPurposeWord;
  readonly onPurposeChange: (purpose: HaikuPurposeWord) => void;
  /** Each purpose's calls in the range; undefined until read. */
  readonly counts: Readonly<Record<HaikuPurposeWord, number | undefined>>;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-3 border-b border-line px-[18px] py-2.5 max-[700px]:px-3.5">
    <span className="text-ui font-medium text-dim">Haiku calls for</span>
    <SegmentedControl
      aria-label="Haiku calls for"
      framed
      className="max-[700px]:flex! max-[700px]:w-full! [&>button]:px-3 [&>button]:py-2 [&>button]:text-ui max-[700px]:[&>button]:min-h-11 max-[700px]:[&>button]:flex-1"
      value={purpose}
      onValueChange={onPurposeChange}
      segments={haikuPurposeWords.map((one) => ({
        value: one,
        label: (
          <>
            {purposeWords[one].segment}
            <em className="ml-1.5 font-mono text-micro text-dim not-italic">
              {counts[one] === undefined ? '·' : formatCount(counts[one])}
            </em>
          </>
        ),
      }))}
    />
  </div>
);
