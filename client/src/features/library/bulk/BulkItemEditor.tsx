import { plural } from '@/lib/words';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EditorFrame } from '@/components/ui/EditorFrame';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { SaveState } from '@/components/ui/SaveState';

import type { ApiError } from '../api/http';
import type { BulkItemRolesReview, ItemKind, Rule, Runbook } from '../api/types';
import { useBulkItemRolesSave } from '../api/queries';
import type { Staged, StagedAction } from '../logic/staged';
import { stagedCounts, toRoleChanges } from '../logic/staged';
import { BulkRoles } from './BulkTabs';
import { ItemRolesReviewDialog } from './ReviewDialog';

/** The most items one save takes (BulkItemRolesRequestSchema). */
const maxItems = 100;

/**
 * Bulk edit of rules or runbooks: roles only. Rules and runbooks differ in what they say (content,
 * trigger, name, description), so only the one thing they share, their roles, is edited together.
 * Ticks stage role changes and are counted; "Review and save" shows the server's preview, and the
 * save applies all of it to every item or none.
 */
export const BulkItemEditor = ({
  kind,
  items,
  staged,
  dispatch,
  preview,
}: {
  readonly kind: ItemKind;
  readonly items: ReadonlyArray<Rule | Runbook>;
  readonly staged: Staged;
  readonly dispatch: (action: StagedAction) => void;
  readonly preview: UseQueryResult<BulkItemRolesReview, ApiError>;
}): ReactElement => {
  const [reviewing, setReviewing] = useState(false);
  const save = useBulkItemRolesSave(kind);
  const count = stagedCounts(staged).total;
  const roles = toRoleChanges(staged);
  const noun = `${kind}${items.length === 1 ? '' : 's'}`;
  const onSave = (): void => {
    if (roles === null) {
      return;
    }
    save.mutate(
      { ids: items.map((item) => item.id), roles },
      {
        onSuccess: () => {
          dispatch({ type: 'reset' });
          setReviewing(false);
        },
      },
    );
  };

  return (
    <>
      <EditorFrame
        title={`Editing ${items.length} ${noun}`}
        subtitle={
          <span className="flex flex-wrap gap-1.5">
            {items.map((item) => (
              <Badge key={item.id} tone="accent">
                {item.name}
              </Badge>
            ))}
          </span>
        }
        status={
          <SaveState
            status={count > 0 ? 'staged' : 'saved'}
            {...(count > 0 ? { detail: plural(count, 'change') } : {})}
            tip={`Bulk changes are staged, not saved as you tick, so a stray click never edits several ${kind}s at once.`}
          />
        }
        footNote={`${plural(count, 'change')} staged across ${items.length} ${noun}`}
        footActions={
          <>
            <Button
              variant="secondary"
              disabled={count === 0}
              onClick={() => dispatch({ type: 'reset' })}
            >
              Discard
            </Button>
            <Button
              disabled={count === 0 || items.length > maxItems}
              onClick={() => setReviewing(true)}
            >
              Review and save
            </Button>
          </>
        }
      >
        {items.length > maxItems ? (
          <InlineNotice boxed tone="warn">
            {items.length} {kind}s are selected and one save takes at most {maxItems}. Untick{' '}
            {items.length - maxItems} to save.
          </InlineNotice>
        ) : null}
        <BulkRoles items={items} staged={staged} dispatch={dispatch} />
        <InlineNotice
          boxed
          tip={`Each ${kind} says something different, so its content, trigger, name and description are edited one ${kind} at a time.`}
        >
          Only roles are edited together. Open one {kind} to edit anything else.
        </InlineNotice>
      </EditorFrame>
      <ItemRolesReviewDialog
        open={reviewing}
        onOpenChange={setReviewing}
        kind={kind}
        count={items.length}
        preview={preview.data}
        previewError={preview.isError ? preview.error.message : null}
        saving={save.isPending}
        saveError={save.isError ? save.error.message : null}
        onSave={onSave}
      />
    </>
  );
};
