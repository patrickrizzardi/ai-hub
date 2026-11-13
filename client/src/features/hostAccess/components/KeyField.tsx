import type { ReactElement } from 'react';

import { Field } from '@/components/ui/Field';
import { TextArea } from '@/components/ui/TextArea';

import { FieldError, FieldHint } from './FieldNote';

/**
 * The write-only private key field of the server dialog and the Secrets key dialog. It is checked
 * as it is left (`onBlur`) that the text is a private key, not a public one. The text is never
 * stored beyond the dialog that holds it.
 */
export const KeyField = ({
  label,
  value,
  onValueChange,
  onBlur,
  problem,
  hint,
}: {
  readonly label: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onBlur: () => void;
  readonly problem: string | undefined;
  readonly hint: string;
}): ReactElement => (
  <Field label={label}>
    {(controlId) => (
      <>
        <TextArea
          id={controlId}
          name="privateKey"
          value={value}
          minHeight={96}
          maxHeight={240}
          placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          aria-invalid={problem !== undefined}
          aria-describedby={`${controlId}-note`}
          onChange={(event) => onValueChange(event.target.value)}
          onBlur={onBlur}
        />
        {problem === undefined ? (
          <FieldHint id={`${controlId}-note`}>{hint}</FieldHint>
        ) : (
          <FieldError id={`${controlId}-note`}>{problem}</FieldError>
        )}
      </>
    )}
  </Field>
);
