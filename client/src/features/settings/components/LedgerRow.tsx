import type { ReactElement, ReactNode } from 'react';
import { useRef } from 'react';

import type { ServicesView } from '@shared/validation/Services';

import type { BadgeTone } from '@/components/ui/Badge';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { cx } from '@/lib/cx';
import { useFocusFallback } from '@/lib/focus';

import type { SettingEditor } from '../useSettingEditor';

// The hub settings have two sources; the services idle timeout (its own Settings page, still read
// from the environment) has a third.
type Source = ServicesView['idleMinutes']['source'];

export const sourceTones: Record<Source, { readonly text: string; readonly tone: BadgeTone }> = {
  stored: { text: 'Stored', tone: 'strong' },
  environment: { text: 'Environment', tone: 'warn' },
  default: { text: 'Default', tone: 'neutral' },
};

/*
 * The ledger lays itself out on its own width, not the window's: beside the settings sidebar, or in
 * a window between a phone's and a desktop's, the four columns would need more room than the table
 * has and push Edit past its edge. Below 48rem of table each row stacks, as it does on a phone.
 */

/** The table's frame: the container the rows' layout reads its width from. */
export const ledgerTable = '@container overflow-hidden rounded-control border border-line bg-panel';

/** The ledger's four columns: setting, in force, source, actions. A narrow table stacks them. */
export const ledgerColumns = '@3xl:grid-cols-[minmax(0,1fr)_132px_228px_168px]';

/** Shown only while the columns are side by side, as the column header row is. */
export const ledgerWide = '@max-3xl:hidden';

/** Stacked buttons are at least 44px tall. */
const phoneButton = '@max-3xl:min-h-11 @max-3xl:text-ui';

interface LedgerRowProps {
  readonly label: string;
  readonly description: string;
  /** The In force cell: the exact value, and its plain reading below it. */
  readonly force: ReactNode;
  readonly source: Source;
  /** The source column's line under the chip, on a wide screen. */
  readonly detail: ReactNode;
  /** The same line on a phone, which carries the reading the In force column shows elsewhere. */
  readonly phoneDetail: ReactNode;
  readonly editor: SettingEditor;
  /** Opens the editor on the value in force. */
  readonly onEdit: () => void;
  /** The editor, shown under the row while it is open. */
  readonly editorBody: ReactNode;
}

/**
 * One setting as one read-only row of the ledger. The value in force stays as it is while an edit
 * is open, unsaved or refused: the row opens an editor strip under itself, and only a saved change
 * moves the In force column. Use default shows on a Stored row only and acts at once.
 */
export const LedgerRow = ({
  label,
  description,
  force,
  source,
  detail,
  phoneDetail,
  editor,
  onEdit,
  editorBody,
}: LedgerRowProps): ReactElement => {
  const chip = sourceTones[source];
  const editing = editor.draft !== undefined;
  const refused = editor.refusal !== undefined;
  const stored = source === 'stored';
  const edit = useRef<HTMLButtonElement>(null);
  // a saved or cancelled edit closes its strip: focus goes back to Edit, which opened it
  useFocusFallback(editing, () => edit.current);
  // Use default goes once it has worked (the row is no longer Stored): focus moves to Edit beside it
  useFocusFallback(stored, () => edit.current);
  return (
    <div
      role="row"
      aria-label={label}
      className={cx(
        'border-t border-line p-3.5 @3xl:px-4',
        editing && 'bg-acc-wash shadow-[inset_2px_0_0_var(--color-acc)]',
      )}
    >
      <div
        className={cx(
          'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 @3xl:gap-x-6 @3xl:gap-y-0',
          ledgerColumns,
          editing && '@max-3xl:gap-y-2.5',
        )}
      >
        <div role="cell" className="min-w-0 @max-3xl:contents">
          <div className="text-row leading-[1.4] font-medium @max-3xl:order-1 @max-3xl:self-baseline">
            {label}
          </div>
          <div className="mt-[3px] text-label leading-normal text-dim @max-3xl:order-3 @max-3xl:col-span-2 @max-3xl:mt-0">
            {description}
          </div>
        </div>
        <div role="cell" className="@max-3xl:order-2 @max-3xl:self-baseline @max-3xl:text-right">
          {force}
        </div>
        <div role="cell" className="min-w-0 @max-3xl:contents">
          <div
            className={cx(
              'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-small leading-normal text-dim @3xl:flex-col @3xl:items-start @3xl:gap-0',
              '@max-3xl:order-4',
              source !== 'default' && '@max-3xl:col-span-2',
            )}
          >
            <Badge tone={chip.tone} size="sm">
              {chip.text}
            </Badge>
            <span className="min-w-0 break-words @max-3xl:hidden @3xl:mt-[5px]">{detail}</span>
            <span className="min-w-0 break-words @3xl:hidden">{phoneDetail}</span>
          </div>
          {source === 'environment' ? (
            <div className="text-small leading-normal text-dim @max-3xl:order-5 @max-3xl:self-center">
              A value saved here takes over from it
            </div>
          ) : null}
        </div>
        <div
          role="cell"
          className={cx(
            'flex justify-end gap-2 @max-3xl:order-6',
            stored && '@max-3xl:col-span-2',
            editing && !refused && '@max-3xl:hidden',
          )}
        >
          {editing ? (
            <span
              className={cx('text-label leading-7 font-medium', refused ? 'text-crit' : 'text-acc')}
            >
              {refused ? 'Not saved' : 'Editing'}
            </span>
          ) : (
            <>
              {stored ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Use default for ${label}`}
                  className={cx(
                    phoneButton,
                    '@max-3xl:flex-1 @max-3xl:ring-1 @max-3xl:ring-line @max-3xl:ring-inset',
                  )}
                  aria-disabled={editor.busy}
                  onClick={() => {
                    if (!editor.busy) {
                      editor.useDefault();
                    }
                  }}
                >
                  Use default
                </Button>
              ) : null}
              <Button
                ref={edit}
                size="sm"
                variant="secondary"
                aria-label={`Edit ${label}`}
                className={cx(
                  phoneButton,
                  'px-3!',
                  stored ? '@max-3xl:flex-1' : '@max-3xl:min-w-16 @max-3xl:px-3.5!',
                )}
                aria-disabled={editor.busy}
                onClick={() => {
                  if (!editor.busy) {
                    onEdit();
                  }
                }}
              >
                Edit
              </Button>
            </>
          )}
        </div>
      </div>
      {editing ? editorBody : null}
      {!editing && refused ? (
        <div role="alert" className="mt-2 text-label leading-snug text-crit">
          {editor.refusal}
        </div>
      ) : null}
    </div>
  );
};
