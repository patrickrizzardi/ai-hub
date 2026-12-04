import type { GitChangeFields, LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { Markdown } from '@/components/ui/Markdown';

import { useProjects } from '../../library/api/queries';
import { linkClass, Section } from './DetailParts';

type GitDetail = Extract<LibraryChangeDetail, { kind: 'git' }>;

/**
 * The pull request a git request is about, as its number: a merge names it when asked; an opened
 * one has it once approved (the request's targetId). Null for every other action, and for an open
 * still waiting.
 */
const pullNumber = (detail: GitDetail): number | null => {
  const fields: GitChangeFields = detail.proposed;
  if (fields.action === 'prMerge') {
    return fields.prNumber ?? detail.targetId;
  }
  return fields.action === 'prCreate' && detail.status === 'approved' ? detail.targetId : null;
};

/** The pull request a merge or an opened pull request is about, linked on GitHub with its number. */
const PullLink = ({ detail }: { readonly detail: GitDetail }): ReactElement | null => {
  const projects = useProjects();
  const { action, projectId } = detail.proposed;
  if (action !== 'prMerge' && action !== 'prCreate') {
    return null;
  }
  const number = pullNumber(detail);
  // the project's stored address is the canonical https://github.com/<owner>/<repo>
  const githubUrl = projects.data?.find((project) => project.id === projectId)?.githubUrl ?? null;
  return (
    <Section title="Pull request">
      <PullText number={number} githubUrl={githubUrl} />
    </Section>
  );
};

/** The pull request's number, linked when the project's address is known. */
const PullText = ({
  number,
  githubUrl,
}: {
  readonly number: number | null;
  readonly githubUrl: string | null;
}): ReactElement => {
  if (number === null) {
    return (
      <p className="m-0 text-body leading-normal text-dim">
        A new pull request: its number and link show here once you approve it.
      </p>
    );
  }
  if (githubUrl === null) {
    return <p className="m-0 text-body leading-normal">#{number}</p>;
  }
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-body leading-normal">
      <a
        href={`${githubUrl}/pull/${number}`}
        target="_blank"
        rel="noreferrer noopener"
        className={`inline-flex items-center gap-1.5 ${linkClass}`}
      >
        #{number} on GitHub
        <Icon name="external" size={12} />
      </a>
      <ItemId kind="PR" id={number} />
    </p>
  );
};

/**
 * What a git request carries beyond its fields: the pull request it opens or merges, and the body
 * of the pull request or issue it opens, rendered as the markdown GitHub will show (the app's one
 * renderer, which shows HTML as code, loads no image and opens links in a new tab).
 */
export const GitRequest = ({ detail }: { readonly detail: GitDetail }): ReactElement => {
  const content = detail.proposed.content ?? '';
  return (
    <>
      <PullLink detail={detail} />
      {content.trim() === '' ? null : (
        <Section title="Body">
          <div className="max-w-[90ch] rounded-control bg-panel px-4 py-3 ring-1 ring-line ring-inset">
            <Markdown source={content} size="bubble" />
          </div>
        </Section>
      )}
    </>
  );
};
