import type { ReactElement } from 'react';

import { MarkBadge } from '../components/Atoms';

export interface ShownMark {
  readonly id: number;
  readonly number: number;
  readonly frameId: string;
}

interface MarkNumbersProps {
  readonly numbers: ReadonlyArray<number>;
  readonly marks: ReadonlyArray<ShownMark>;
  readonly onShowMark: (frameId: string, markId: number) => void;
}

export const MarkNumbers = ({ numbers, marks, onShowMark }: MarkNumbersProps): ReactElement => (
  <>
    {numbers.map((number) => {
      const mark = marks.find((held) => held.number === number);
      return mark === undefined ? (
        <MarkBadge key={number} number={number} />
      ) : (
        <button
          key={number}
          type="button"
          aria-label={`Show mark ${number} on the page`}
          onClick={() => onShowMark(mark.frameId, mark.id)}
          className="inline-grid min-h-6 min-w-6 cursor-pointer place-items-center border-0 bg-transparent p-0 align-middle max-sm:min-h-11 max-sm:min-w-11"
        >
          <MarkBadge number={number} />
        </button>
      );
    })}
  </>
);
