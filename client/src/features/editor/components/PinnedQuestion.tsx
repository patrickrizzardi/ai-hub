import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Markdown } from '@/components/ui/Markdown';
import { useNow } from '@/lib/clock';
import { describeFailure } from '@/lib/failure';
import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import { formatAge } from '../../org/running/runStates';
import { useAnswerQuestion } from '../../sessions/api/questions';
import type { DockTab } from '../logic/dock';
import { LaneBadge } from './LaneBadge';

/**
 * An agent's open question, pinned on top of the dock whichever chat shows (ui-standards
 * "Editor"). A pick-one question is answered here with its own options; any other kind opens the
 * asking agent's chat, where the full form is, through Reply….
 */
export const PinnedQuestion = ({
  question,
  tab,
  onReply,
}: {
  readonly question: SessionQuestionView;
  /** The chat the question was asked in, for its badge and name. */
  readonly tab: DockTab;
  readonly onReply: () => void;
}): ReactElement => {
  const answer = useAnswerQuestion();
  const now = useNow();
  const waiting = formatAge(now - Date.parse(question.createdAt));
  return (
    <section
      aria-label={`${tab.name} needs input`}
      className="grid gap-2 rounded-control border border-warn-edge bg-warn-wash px-3 py-2.5"
    >
      <div className="flex items-center gap-2 text-label">
        {tab.lane === null ? null : <LaneBadge lane={tab.lane} />}
        <b className="font-semibold text-fg">{tab.name}</b>
        <span className="text-warn">needs input · {waiting}</span>
      </div>
      <div className="text-ui leading-normal text-fg">
        <Markdown source={question.text} size="bubble" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {question.kind === 'choice'
          ? question.options.map((option, index) => (
              <Button
                key={option}
                variant="secondary"
                size="sm"
                aria-disabled={answer.isPending}
                onClick={() => {
                  if (!answer.isPending) {
                    answer.mutate({ question, picked: [index], text: null });
                  }
                }}
              >
                {option}
              </Button>
            ))
          : null}
        <Button variant="ghost" size="sm" onClick={onReply}>
          Reply…
        </Button>
      </div>
      {answer.isError ? (
        <p role="alert" className="m-0 text-small leading-normal text-warn">
          {describeFailure(answer.error).message}
        </p>
      ) : null}
    </section>
  );
};
