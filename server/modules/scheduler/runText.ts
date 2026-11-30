import { escapePromptText } from '../notes/promptText';
import { OUTCOME_LABELS } from './outcome';

/*
 * The first message of a scheduled run: the job's brief word for word, then the hub's block. The
 * block says what a person running the job by hand would otherwise answer: nobody is watching, so
 * the agent does not ask, it goes ahead on stated assumptions, and it ends its reply with the
 * lines outcome.ts reads. It assumes nothing about the owner's rules or the agent's tools.
 */
export const scheduledRunText = (job: {
  name: string;
  brief: string;
  lastRunAt: Date | null;
}): string => {
  const last =
    job.lastRunAt === null
      ? 'This is the first run of this job.'
      : `The previous run of this job started at ${job.lastRunAt.toISOString()}.`;
  const outcomes = Object.values(OUTCOME_LABELS).join(', ');
  return `${job.brief}

---
This message comes from the hub, not from a person. It is a scheduled, unattended run of the job "${escapePromptText(job.name)}". ${last}

No one is watching this run and no one can answer a question, so do not ask any. Where something is unclear, choose the most reasonable reading, carry on, and list each such choice as an assumption.

End your final reply with these lines, exactly in this form:
OUTCOME: <exactly one of: ${outcomes}>
ASSUMPTIONS:
- one assumption per line, or the word none

Choose the outcome that fits: "${OUTCOME_LABELS.nothingFound}" when there was nothing to report or change, "${OUTCOME_LABELS.reportedFindings}" when you found things and told the reader about them, "${OUTCOME_LABELS.madeChanges}" when you changed something.`;
};
