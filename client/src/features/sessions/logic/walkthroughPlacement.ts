import type { WalkthroughView } from '@shared/validation/Walkthrough';

import type { Atom } from './atom';

export type WalkthroughDisplay =
  | { readonly as: 'step'; readonly stepKey: string }
  | { readonly as: 'card' }
  | { readonly as: 'record' };

const atomOf = (view: WalkthroughView, display: WalkthroughDisplay): Atom => {
  const part = display.as === 'step' ? `step-${display.stepKey}` : display.as;
  return {
    key: `walkthrough-${view.id}-${part}`,
    ms: null,
    body: { kind: 'walkthrough', view, display },
  };
};

const lastBefore = (atoms: ReadonlyArray<Atom>, at: number): number => {
  let after = -1;
  atoms.forEach((atom, position) => {
    if (atom.ms !== null && atom.ms <= at) {
      after = position;
    }
  });
  return after;
};

const timeOf = (iso: string | null, fallback: string): number => {
  const parsed = Date.parse(iso ?? fallback);
  return Number.isNaN(parsed) ? Date.parse(fallback) : parsed;
};

const placeFinished = (atoms: Array<Atom>, view: WalkthroughView): void => {
  const at = timeOf(view.endedAt, view.createdAt);
  atoms.splice(lastBefore(atoms, at) + 1, 0, atomOf(view, { as: 'record' }));
};

const placeLive = (atoms: Array<Atom>, view: WalkthroughView): void => {
  let floor = -1;
  const folded = view.steps
    .flatMap((step) => {
      if (step.state === 'removed' && step.removed !== null) {
        return [{ step, at: timeOf(step.removed.at, view.createdAt) }];
      }
      return (step.state === 'done' || step.state === 'skipped') && step.postedAt !== null
        ? [{ step, at: timeOf(step.postedAt, view.createdAt) }]
        : [];
    })
    .sort((left, right) => left.at - right.at);
  for (const { step, at } of folded) {
    const position = Math.max(lastBefore(atoms, at) + 1, floor + 1);
    atoms.splice(position, 0, atomOf(view, { as: 'step', stepKey: step.key }));
    floor = position;
  }
  atoms.push(atomOf(view, { as: 'card' }));
};

export const placeWalkthroughs = (
  atoms: Array<Atom>,
  views: ReadonlyArray<WalkthroughView>,
): void => {
  for (const view of views) {
    if (view.state === 'live') {
      placeLive(atoms, view);
    } else {
      placeFinished(atoms, view);
    }
  }
};
