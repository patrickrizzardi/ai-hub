import type { RuleConflictView } from '@shared/validation/RuleSync';
import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import type { DiffLayout } from '@/components/ui/DiffRows';
import { Spinner } from '@/components/ui/Spinner';
import { describeFailure } from '@/lib/failure';

import { conflictDiffInput } from '../logic/ruleConflict';
import { Section } from './DetailParts';
import { TextDiff } from './TextDiff';

/** What the Inbox knows about the conflicts, for the card open on screen. */
export interface ConflictDiffState {
  /** The hub's conflict for this card; undefined when it lists none (an ordinary card, or none yet). */
  readonly conflict: RuleConflictView | undefined;
  /** The read of the conflicts is out; only a conflict-titled card waits for it. */
  readonly loading: boolean;
  /** Why the read failed, or null. */
  readonly error: unknown;
  readonly layout: DiffLayout;
  readonly onLayoutChange: (layout: DiffLayout) => void;
}

/**
 * The difference between the repository's and the hub's version of a conflicting rule file, under
 * the card's request. Shown only for a card the hub holds a conflict for; a failed read is said in
 * place, never left as an empty pane.
 */
export const RuleConflictDiff = ({
  state,
  conflictTitled,
}: {
  readonly state: ConflictDiffState;
  /** The card is titled as a conflict, so a read that fails or is out concerns it. */
  readonly conflictTitled: boolean;
}): ReactElement | null => {
  if (state.conflict !== undefined) {
    const { label, before, after } = conflictDiffInput(state.conflict);
    return (
      <TextDiff
        label={label}
        before={before}
        after={after}
        layout={state.layout}
        onLayoutChange={state.onLayoutChange}
      />
    );
  }
  if (!conflictTitled) {
    return null;
  }
  if (state.error !== null && state.error !== undefined) {
    return (
      <Section title="The two versions" label="The two versions">
        <Banner tone="warn" role="alert">
          <b>The two versions could not be loaded.</b> {describeFailure(state.error).message}
        </Banner>
      </Section>
    );
  }
  return state.loading ? <Spinner label="Loading the two versions" /> : null;
};
