import type { ReactElement } from 'react';
import { useId } from 'react';

import type { ShareMarksSetting } from '@shared/validation/ArtifactShare';

import { Icon } from '@/components/ui/Icon';

import { ChoiceRow } from './ChoiceRow';
import type { ShareDraft } from './logic/draft';
import { marksChoice } from './logic/draft';
import { Legend } from './ShareFormLegend';

interface MarksSectionProps {
  readonly draft: ShareDraft;
  readonly change: (next: Partial<ShareDraft>) => void;
  readonly savedMarks: ShareMarksSetting | null;
  readonly outsideMarks: number;
}

const outsideWords = (count: number, verb: 'stay' | 'stays'): string =>
  `${count} outside ${count === 1 ? 'mark' : 'marks'} ${verb}`;

const helperOf = (
  draft: ShareDraft,
  savedMarks: ShareMarksSetting | null,
  outsideMarks: number,
): string => {
  if (savedMarks !== null && savedMarks !== 'hidden' && draft.marks === 'hidden') {
    const stays =
      outsideMarks === 0 ? '' : ` The ${outsideWords(outsideMarks, 'stay')} in your Marks tab.`;
    return `Viewers stop seeing and adding marks when you save.${stays}`;
  }
  if (draft.access === 'public' && draft.marks === 'read') {
    if (savedMarks === 'write') {
      const stays =
        outsideMarks === 0
          ? ''
          : ` The ${outsideWords(outsideMarks, 'stay')} in your Marks tab, guests’ included.`;
      return `Nobody on the link can add, edit or delete marks once you save.${stays}`;
    }
    return 'Anyone with the link reads your comments. Signed-in viewers’ addresses show shortened (d…@northwind-legal.com).';
  }
  if (savedMarks === null) {
    return 'Marks people add will show in your Marks tab, tagged Outside.';
  }
  return 'Marks people already added stay in your Marks tab whatever you choose here.';
};

export const MarksSection = ({
  draft,
  change,
  savedMarks,
  outsideMarks,
}: MarksSectionProps): ReactElement => {
  const group = useId();
  const publicLink = draft.access === 'public';
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <Legend>Marks on the page</Legend>
      <ChoiceRow
        name={group}
        value="hidden"
        checked={draft.marks === 'hidden'}
        onChoose={() => change(marksChoice('hidden'))}
        title="Hidden"
        description="Only you see marks. Nothing shows on the shared page."
      />
      <ChoiceRow
        name={group}
        value="read"
        checked={draft.marks === 'read'}
        onChoose={() => change(marksChoice('read'))}
        title={
          <>
            <Icon
              name="eye"
              size={14}
              className={draft.marks === 'read' ? 'text-acc' : 'text-dim'}
            />
            Viewers see them
          </>
        }
        description={
          publicLink
            ? 'Everyone who opens the link sees your marks on the version shown.'
            : 'Everyone who opens the link sees the marks on the version shown, yours and other viewers’.'
        }
      />
      <ChoiceRow
        name={group}
        value="write"
        checked={draft.marks === 'write'}
        onChoose={() => change(marksChoice('write'))}
        title={
          <>
            <Icon
              name="userPlus"
              size={14}
              className={draft.marks === 'write' ? 'text-acc' : 'text-dim'}
            />
            Viewers add them
          </>
        }
        description={
          publicLink
            ? 'Anyone with the link can also draw and comment, no sign-in. People signed in with their email are named by it; everyone else types a name. Their marks show in your Marks tab, tagged Outside.'
            : 'People on the list can also draw and comment. Their marks show in your Marks tab, tagged Outside with their email.'
        }
      >
        {publicLink && draft.marks === 'write' ? (
          <span className="flex items-start gap-1.5 text-small leading-normal text-prose">
            <Icon name="globe" size={13} className="mt-px flex-none text-warn" />
            <span>
              <b className="font-semibold text-warn">Anyone can add marks.</b> Typed names aren’t
              checked, so a guest can call themselves anything. Their marks show as guest in your
              Marks tab.
            </span>
          </span>
        ) : undefined}
      </ChoiceRow>
      <p className="m-0 text-small leading-normal text-dim">
        {helperOf(draft, savedMarks, outsideMarks)}
      </p>
    </fieldset>
  );
};
