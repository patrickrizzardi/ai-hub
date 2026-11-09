import { Banner } from '@/components/ui/Banner';
import type { LibraryChangeDetail, LibraryDeleteImpact } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { Section } from './DetailParts';

const names = (items: ReadonlyArray<{ name: string }>): string =>
  items.map((item) => item.name).join(', ');

/** Who loses a rule or runbook: the words the Library's own delete confirm uses. */
const usedBy = (kind: string, count: number): string => {
  if (count === 0) {
    return `No agent gets this ${kind} right now.`;
  }
  return count === 1
    ? `1 agent gets this ${kind} and will lose it.`
    : `${count} agents get this ${kind} and will lose it.`;
};

const lines = (impact: LibraryDeleteImpact): Array<string> => {
  switch (impact.kind) {
    case 'agent':
      return ['Its roles and attachments go with it; rules and runbooks stay in the library.'];
    case 'rule':
    case 'runbook':
      return [usedBy(impact.kind, impact.agentCount)];
    case 'role':
    default:
      return [
        impact.agents.length === 0
          ? `No agent loses anything: none gets an item only through ${impact.role.name}.`
          : 'The role leaves every agent, rule and runbook that has it. Agents keep what they have by hand or through other roles.',
      ];
  }
};

/**
 * What approving a delete takes away, in place of a change's fields and diff: the same answers the
 * Library's delete confirms give (a live agent, the agents that lose a rule or runbook, each
 * agent's losses for a role), read by the server when the request is read. Nothing once the item is
 * gone.
 */
export const DeleteImpact = ({
  detail,
}: {
  readonly detail: LibraryChangeDetail;
}): ReactElement | null => {
  const { impact } = detail;
  if (impact === null) {
    return null;
  }
  return (
    <>
      {impact.kind === 'agent' && impact.live ? (
        <Banner tone="crit" role="note">
          <b>In a live session.</b> {detail.targetName} is in a live session right now. That session
          keeps running and keeps its history.
        </Banner>
      ) : null}
      <Section title="What the delete takes away">
        {lines(impact).map((line) => (
          <p key={line} className="m-0 max-w-[90ch] text-body leading-[1.6] text-prose">
            {line}
          </p>
        ))}
        {impact.kind === 'role'
          ? impact.agents.map(({ agent, lostRules, lostRunbooks }) => (
              <section
                key={agent.id}
                aria-label={agent.name}
                className="grid gap-1 rounded-control bg-bg px-3 py-2.5"
              >
                <b className="text-body font-medium">{agent.name}</b>
                {lostRules.length > 0 ? (
                  <p className="m-0 font-mono text-label leading-normal text-crit">
                    − rules: {names(lostRules)}
                  </p>
                ) : null}
                {lostRunbooks.length > 0 ? (
                  <p className="m-0 font-mono text-label leading-normal text-crit">
                    − runbooks: {names(lostRunbooks)}
                  </p>
                ) : null}
              </section>
            ))
          : null}
      </Section>
    </>
  );
};
