import type { ReactElement } from 'react';

import type { AttachmentScope } from '@shared/validation/ServiceAttachment';

/** The two scope choices as cards, for the attach dialog's choice and the edit dialog's read-only pair. */
export const scopeSegments = (
  projectName: string,
): Array<{ value: AttachmentScope; label: ReactElement }> => [
  {
    value: 'project',
    label: (
      <>
        <span className="text-row leading-[1.3] font-medium">For the project</span>
        <span className="text-small leading-[1.4] text-dim [[aria-checked=true]_&]:text-prose">
          One set of databases that every {projectName} session shares.
        </span>
      </>
    ),
  },
  {
    value: 'session',
    label: (
      <>
        <span className="text-row leading-[1.3] font-medium">Per session</span>
        <span className="text-small leading-[1.4] text-dim [[aria-checked=true]_&]:text-prose">
          Each session gets its own copy, named with the session and dropped when it ends, so
          parallel agents don’t collide.
        </span>
      </>
    ),
  },
];
