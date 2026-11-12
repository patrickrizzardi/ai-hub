import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { Car, CarKind } from '../logic/budget';
import { hasBudget } from '../logic/budget';
import type { Names } from '../logic/names';

const carFill: Record<CarKind, string> = {
  all: 'bg-car-all',
  role: 'bg-car-role',
  own: 'bg-car-own',
};

const sharedWith = (car: Car, names: Names): string => names.sharing(car.note);

/**
 * The budget strip (docs/mockups/notes.html): one car per always-on note, as long as its header
 * tokens on a scale of `scale` tokens; the white line is the budget, and cars past it are amber. A
 * note the count worker has not measured is a dashed stub, never a zero-width car, so it stays in
 * view. Each car says what it is in a tooltip; the strip says its total in its label.
 */
export const BudgetStrip = ({
  cars,
  budgetTokens,
  usedTokens,
  scale,
  names,
}: {
  readonly cars: ReadonlyArray<Car>;
  readonly budgetTokens: number;
  readonly usedTokens: number;
  readonly scale: number;
  readonly names: Names;
}): ReactElement => {
  const unmeasured = cars.filter((car) => car.tokens === null).length;
  const label = [
    `${cars.length} always-on ${cars.length === 1 ? 'note' : 'notes'}`,
    hasBudget(budgetTokens)
      ? `${usedTokens} of ${budgetTokens} tokens`
      : `${usedTokens} tokens, no budget`,
    ...(unmeasured === 0 ? [] : [`${unmeasured} not yet measured`]),
  ].join(', ');
  return (
    <div role="img" aria-label={label} className="relative mt-3.5 flex h-3.5 min-w-0 gap-px">
      {cars.map((car) => {
        const tip = [
          car.note.title,
          car.tokens === null ? 'not yet measured' : `${car.tokens} tokens`,
          sharedWith(car, names),
          ...(car.past ? ['past the budget'] : []),
        ].join(' · ');
        return car.tokens === null ? (
          <span
            key={car.note.id}
            title={tip}
            className="h-full w-2.5 flex-none rounded-[1px] outline-1 -outline-offset-1 outline-dim outline-dashed"
          />
        ) : (
          <span
            key={car.note.id}
            title={tip}
            style={{ width: `${(car.tokens / scale) * 100}%` }}
            className={cx(
              'h-full flex-none rounded-[1px]',
              car.past ? 'bg-warn' : carFill[car.kind],
            )}
          />
        );
      })}
      {hasBudget(budgetTokens) ? (
        <span
          data-budget={budgetTokens}
          style={{ left: `calc(${(budgetTokens / scale) * 100}% - 1px)` }}
          className="absolute -top-1 -bottom-1 w-0.5 bg-fg after:absolute after:-top-3.5 after:left-1 after:font-mono after:text-small after:leading-none after:whitespace-nowrap after:text-dim after:content-[attr(data-budget)]"
        />
      ) : null}
    </div>
  );
};
