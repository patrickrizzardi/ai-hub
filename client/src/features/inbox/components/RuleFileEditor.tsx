import type { UnimportableRuleCard } from '@shared/validation/RuleSync';
import type { ReactElement, RefObject } from 'react';

import { Banner } from '@/components/ui/Banner';
import { describeFailure } from '@/lib/failure';

import { useDismissRuleCard, useFixRuleCard } from '../api/ruleCards';
import { useRuleEdit } from './useRuleEdit';
import { Section } from './DetailParts';
import { RuleProblemBanner } from './RuleFileBanners';
import { RuleFileFields } from './RuleFileFields';
import { RuleFileFixSteps } from './RuleFileFixSteps';
import { RuleFileFooter } from './RuleFileFooter';

/** The hint beside the actions: why Fix and import is off, or what Dismiss does. */
const hintFor = (
  busy: 'fix' | 'dismiss' | null,
  card: UnimportableRuleCard,
  canFix: boolean,
): string => {
  if (busy !== null) {
    return 'Fields held while it works';
  }
  if (!card.fixable) {
    return 'Only Dismiss applies: the file has to be fixed in the repository.';
  }
  return canFix
    ? 'Dismiss closes the card. The hub asks again only if the file changes.'
    : 'Fix and import turns on once every field fits.';
};

/**
 * The live part of an unimportable-rule card (card #519): what is wrong, the fields to correct, what
 * Fix and import will do, and the two actions. The hub is the authority: the typed text is checked by
 * it once the owner pauses, and Fix and import turns on only when that check finds nothing wrong.
 * With nothing changed the file's own problems stand, which needs no request. Renders the scrolling
 * body and the footer, as two siblings of the detail's column.
 */
export const RuleFileEditor = ({
  card,
  onDecided,
  titleRef,
}: {
  /** The card as the hub reads it now, with its file's fields and problems. */
  readonly card: UnimportableRuleCard;
  /** The owner answered the card: the Inbox's Decided group should be showing it. */
  readonly onDecided: () => void;
  /** Where the focus goes once the card is answered. */
  readonly titleRef: RefObject<HTMLHeadingElement | null>;
}): ReactElement => {
  const fix = useFixRuleCard();
  const dismiss = useDismissRuleCard();
  const { fields } = card;
  const { values, setValues, edits, checking, problems, canFix, checkError } = useRuleEdit(card);
  const refusal = fix.error ?? dismiss.error ?? checkError;
  let busy: 'fix' | 'dismiss' | null = null;
  if (fix.isPending) {
    busy = 'fix';
  } else if (dismiss.isPending) {
    busy = 'dismiss';
  }

  const answered = { onSuccess: onAnswered(onDecided, titleRef) };
  return (
    <>
      <div className="grid min-h-0 flex-1 content-start gap-5 overflow-auto px-5 pt-[18px] pb-6 max-[760px]:px-4 max-[760px]:pt-4">
        {refusal === null ? null : (
          <Banner tone="warn" role="alert">
            {describeFailure(refusal).message}
          </Banner>
        )}
        {card.problems.length === 0 ? (
          <Banner tone="neutral" role="note">
            <b>Nothing is wrong with this file now.</b> The hub imports it on its next sync and
            closes this card, so there is nothing to fix. You can dismiss it.
          </Banner>
        ) : (
          <RuleProblemBanner problems={card.problems} fixable={card.fixable} />
        )}
        {card.fixable && fields !== null ? (
          <>
            <Section caps title="Fix it here" label="Fix it here">
              <RuleFileFields
                card={card}
                fields={fields}
                values={values}
                onChange={(next) => {
                  fix.reset();
                  setValues(next);
                }}
                held={busy !== null}
                checking={checking}
                problems={problems}
                edited={{
                  name: edits.name !== undefined,
                  description: edits.description !== undefined,
                }}
              />
            </Section>
            <RuleFileFixSteps
              card={card}
              newName={edits.name}
              descriptionChanged={edits.description !== undefined}
            />
          </>
        ) : null}
      </div>
      <RuleFileFooter
        hint={hintFor(busy, card, canFix)}
        canFix={canFix}
        busy={busy}
        onDismiss={() => dismiss.mutate(card, answered)}
        onFix={() => fix.mutate({ card, fields: edits }, answered)}
      />
    </>
  );
};

/** What happens when a request answers: the Decided group opens and the focus goes to the title. */
const onAnswered =
  (onDecided: () => void, titleRef: RefObject<HTMLHeadingElement | null>) => (): void => {
    onDecided();
    titleRef.current?.focus();
  };
