import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';

import type { Note } from '../api/types';

export type Notice =
  | { readonly kind: 'archived'; readonly note: Note }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * What the last archive or restore did, over the list. Archiving is reversible, so there is no
 * confirm dialog: this notice offers Undo instead.
 */
export const NoticeBar = ({
  notice,
  undoing,
  onUndo,
  onDismiss,
}: {
  readonly notice: Notice;
  readonly undoing: boolean;
  readonly onUndo: (note: Note) => void;
  readonly onDismiss: () => void;
}): ReactElement => (
  <div className="flex items-start gap-2.5 px-[18px] py-2 @max-[900px]/list:px-3.5">
    <div className="min-w-0 flex-1">
      {notice.kind === 'archived' ? (
        <Banner tone="ok">
          <b>Archived “{notice.note.title}”.</b> It reaches no session now; Undo puts it back as it
          was.
        </Banner>
      ) : (
        <Banner tone="crit" role="alert">
          <b>Not done.</b> {notice.message}
        </Banner>
      )}
    </div>
    {notice.kind === 'archived' ? (
      <Button variant="ghost" aria-disabled={undoing} onClick={() => onUndo(notice.note)}>
        <Icon name="restore" size={14} />
        Undo
      </Button>
    ) : null}
    <Button variant="ghost" iconOnly aria-label="Dismiss" onClick={onDismiss}>
      <Icon name="close" size={14} />
    </Button>
  </div>
);
