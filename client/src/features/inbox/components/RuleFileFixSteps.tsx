import type { UnimportableRuleCard } from '@shared/validation/RuleSync';
import type { ReactElement } from 'react';

import { Section } from './DetailParts';

/** What "Fix and import" will do to the file, in the owner's words, before it is pressed. */
export const RuleFileFixSteps = ({
  card,
  newName,
  descriptionChanged,
}: {
  readonly card: UnimportableRuleCard;
  /** The name the owner typed when it differs from the file's. */
  readonly newName: string | undefined;
  readonly descriptionChanged: boolean;
}): ReactElement => {
  const destination =
    card.fileUrl === null ? 'the rules-sync branch' : 'the rules-sync pull request';
  const path = <span className="font-mono">{card.path}</span>;
  const change =
    newName === undefined ? (
      <>Rewrites the fields you changed in {path}</>
    ) : (
      <>
        {card.hasFrontmatter === false ? 'Adds a frontmatter block with ' : 'Changes '}
        {card.hasFrontmatter === false ? null : (
          <>
            <span className="font-mono">name: {card.fields?.name}</span>
            {' to '}
          </>
        )}
        <span className="font-mono">name: {newName}</span>
        {descriptionChanged ? ' and rewrites the description' : null} in {path}
      </>
    );
  return (
    <Section caps title="What “Fix and import” does" label="What Fix and import does">
      <ol className="m-0 list-decimal pl-[18px] text-ui leading-[1.7] text-prose">
        <li>
          {change} on {destination}
          {newName === undefined ? ' (body untouched).' : '. The file keeps its path.'}
        </li>
        <li>Imports the rule into {card.projectName}&rsquo;s library now.</li>
      </ol>
    </Section>
  );
};
