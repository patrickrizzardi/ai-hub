import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';

import { prSectionsOf } from '../logic/prSections';
import type { ProofView } from '../logic/proofView';

const Heading = ({ children }: { readonly children: string }): ReactElement => (
  <h2 className="m-0 text-ui font-semibold">{children}</h2>
);

const BodySections = ({ body }: { readonly body: string | null }): ReactElement => {
  if (body === null) {
    return (
      <p className="m-0 text-label text-dim">
        This head’s verdict holds no description. It is read again when the verdict is next
        computed.
      </p>
    );
  }
  const sections = prSectionsOf(body);
  const shown = sections.length > 0 ? sections : [{ title: 'Description', markdown: body }];
  return (
    <>
      {shown.map((section) => (
        <section key={section.title} aria-label={section.title} className="grid gap-2">
          <Heading>{section.title}</Heading>
          <Markdown source={section.markdown} size="bubble" />
        </section>
      ))}
    </>
  );
};

export const PrContentPanel = ({ view }: { readonly view: ProofView }): ReactElement => {
  const unlisted = view.changedFileCount - view.changedFiles.length;
  return (
    <div className="grid gap-5">
      <p className="m-0 flex items-start gap-2 text-ui leading-normal">
        <Icon name="checkCircle" size={15} className="mt-0.5 flex-none text-ok" />
        <span>
          <b className="font-semibold">No screen changes in this PR.</b> It touches no feature-map
          path, so no drive is needed.
        </span>
      </p>
      <BodySections body={view.prBody} />
      <section aria-label="Changed files" className="grid gap-2">
        <div className="flex items-center gap-2">
          <Heading>Changed files</Heading>
          <span className="rounded-chip bg-surface-3 px-1.5 py-0.5 font-mono text-micro font-medium text-dim">
            {view.changedFileCount}
          </span>
        </div>
        {view.changedFiles.length === 0 ? (
          <p className="m-0 text-label text-dim">No changed file was stored for this head.</p>
        ) : (
          <ul className="m-0 grid list-none gap-0.5 p-0 font-mono text-label">
            {view.changedFiles.map((path) => (
              <li key={path} className="break-all">
                {path}
              </li>
            ))}
          </ul>
        )}
        {unlisted > 0 ? (
          <p className="m-0 text-label text-dim">and {unlisted} more not listed.</p>
        ) : null}
      </section>
    </div>
  );
};
