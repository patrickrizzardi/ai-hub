import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { SealedTokenRow } from '@/components/ui/SealedTokenRow';
import { TextInput } from '@/components/ui/TextInput';

import { FieldError, Hint, TokenField } from '../../secrets/components/dialogParts';
import type { KeyChoice } from '../logic/mcpDraft';
import type { McpServerView } from '@shared/validation/McpServer';

/** One line of text the dialog sets, with the hub's refusal and a hint under it. */
export const TextField = ({
  label,
  value,
  onChange,
  onBlur,
  error,
  hint,
  placeholder,
  narrow = false,
}: {
  readonly label: ReactNode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** When the owner leaves the field: the Address looks up the server's sign-in then. */
  readonly onBlur?: () => void;
  readonly error: string | null;
  readonly hint: ReactNode;
  readonly placeholder: string;
  readonly narrow?: boolean;
}): ReactElement => (
  <Field label={label}>
    {(controlId) => (
      <>
        <TextInput
          id={controlId}
          value={value}
          className={narrow ? 'max-w-[260px] font-mono text-ui' : 'font-mono text-ui'}
          placeholder={placeholder}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={`${controlId}-note`}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
        <FieldError id={`${controlId}-note`} message={error} marked />
        <Hint>{hint}</Hint>
      </>
    )}
  </Field>
);

export const NameField = ({
  value,
  onChange,
  error,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error: string | null;
}): ReactElement => (
  <TextField
    label="Name"
    value={value}
    onChange={onChange}
    error={error}
    placeholder="meshy"
    narrow
    hint={`Lowercase letters, digits and “_”, starting with a letter. Agents see its tools as mcp__${value === '' ? 'name' : value}__tool.`}
  />
);

export const AddressField = ({
  value,
  onChange,
  onBlur,
  error,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onBlur: () => void;
  readonly error: string | null;
}): ReactElement => (
  <TextField
    label="Address"
    value={value}
    onChange={onChange}
    onBlur={onBlur}
    error={error}
    placeholder="https://mcp.example.com/mcp"
    hint="An https address. The key goes in the API key field, not in the address."
  />
);

/** The stored key's row while the draft keeps or removes it: what the hub holds, never the key. */
const StoredKey = ({
  removing,
  onChoice,
}: {
  readonly removing: boolean;
  readonly onChoice: (choice: KeyChoice) => void;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <span className="text-label font-medium text-dim">API key</span>
    {removing ? (
      <SealedTokenRow
        aria-label="API key"
        label="The key is removed when you save. The server is then called with no key."
        actions={
          <Button variant="ghost" size="sm" onClick={() => onChoice('keep')}>
            Keep the key
          </Button>
        }
      />
    ) : (
      <SealedTokenRow
        aria-label="API key"
        label="Key set · sealed, never shown again"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => onChoice('replace')}>
              Replace key
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onChoice('remove')}>
              Remove key
            </Button>
          </>
        }
      />
    )}
  </div>
);

/**
 * The write-only key. A new server, or one with no key, takes an optional key in a password field.
 * A server with a key shows "Key set" with Replace and Remove; Replace opens the password field
 * for the new key, and "Keep the current key" closes it again.
 */
export const KeyFields = ({
  server,
  value,
  onChange,
  choice,
  onChoice,
  error,
}: {
  /** The server being edited; null for a new one. */
  readonly server: McpServerView | null;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly choice: KeyChoice;
  readonly onChoice: (choice: KeyChoice) => void;
  readonly error: string | null;
}): ReactElement => {
  if (server?.auth === 'key' && choice !== 'replace') {
    return <StoredKey removing={choice === 'remove'} onChoice={onChoice} />;
  }
  const replacing = server?.auth === 'key';
  return (
    <div className="grid gap-2">
      <TokenField
        label={replacing ? 'New API key' : 'API key'}
        optional={!replacing}
        value={value}
        onChange={onChange}
        error={error}
        markError
        hint={
          replacing
            ? 'Replaces the saved key and clears the last Test.'
            : 'Sent as a Bearer key. Once saved it is sealed: it can be replaced or removed, never shown again.'
        }
      />
      {replacing ? (
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onChoice('keep');
              onChange('');
            }}
          >
            Keep the current key
          </Button>
        </div>
      ) : null}
    </div>
  );
};
