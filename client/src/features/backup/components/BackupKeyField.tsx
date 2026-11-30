import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { SealedTokenRow } from '@/components/ui/SealedTokenRow';

import { TokenField } from '../../secrets/components/dialogParts';
import type { KeyChoice, KeyDraft } from '../logic/backupDraft';

/**
 * One write-only key. While the hub holds none, a password field takes it. Once it holds one, the
 * field shows "set" with Replace and Clear: Replace opens the password field for the new key, and
 * Keep the current key closes it again. The key's value is never shown and never pre-filled.
 */
export const BackupKeyField = ({
  label,
  isSet,
  draft,
  onChange,
  error,
}: {
  readonly label: string;
  /** Whether the hub holds this key. */
  readonly isSet: boolean;
  readonly draft: KeyDraft;
  readonly onChange: (draft: KeyDraft) => void;
  readonly error: string | null;
}): ReactElement => {
  const choose = (choice: KeyChoice): void => {
    onChange({ choice, text: '' });
  };
  if (isSet && draft.choice !== 'replace') {
    const clearing = draft.choice === 'remove';
    return (
      <div className="grid gap-[7px]">
        <span className="text-label font-medium text-dim">{label}</span>
        <SealedTokenRow
          aria-label={label}
          label={
            clearing
              ? `${label} is cleared when you save.`
              : `${label} set · sealed, never shown again`
          }
          actions={
            clearing ? (
              <Button variant="ghost" size="sm" onClick={() => choose('keep')}>
                Keep the current key
              </Button>
            ) : (
              <>
                <Button variant="secondary" size="sm" onClick={() => choose('replace')}>
                  Replace
                </Button>
                <Button variant="ghost" size="sm" onClick={() => choose('remove')}>
                  Clear
                </Button>
              </>
            )
          }
        />
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <TokenField
        label={isSet ? `New ${label.toLowerCase()}` : label}
        value={draft.text}
        onChange={(text) => onChange({ choice: draft.choice, text })}
        error={error}
        hint={
          isSet
            ? 'Replaces the saved key.'
            : 'Not set. Once saved it is sealed: it can be replaced or cleared, never shown.'
        }
      />
      {isSet ? (
        <div>
          <Button variant="ghost" size="sm" onClick={() => choose('keep')}>
            Keep the current key
          </Button>
        </div>
      ) : null}
    </div>
  );
};
